#!/usr/bin/env node
/**
 * Validador estático de migrations SQL para CI/CD (Diário de Bordo).
 *
 * Verifica:
 * 1. Ordem estrita e sequencial dos arquivos em migrations/ (NNN_descricao.sql).
 * 2. Coerência do cabeçalho `-- MIGRATION:` com o nome real do arquivo.
 * 3. Presença dos artefatos de bootstrap na 000 (btree_gist, perfis, escalas, chk_*, excl_*, bucket avatars).
 * 4. Hardening de todas as funções SECURITY DEFINER:
 *    - `SET search_path = public, pg_temp`
 *    - `REVOKE ALL ON FUNCTION ... FROM ... PUBLIC ... anon`
 *    - `GRANT EXECUTE ON FUNCTION ... TO authenticated` (para não-triggers)
 * 5. Consistência de assinaturas (RETURNS) entre migrations, impedindo regressões
 *    como `RETURNS SETOF UUID` vs `RETURNS TABLE (organizacao_id UUID)`.
 * 6. Presença de `WITH (security_invoker = true)` em todas as views criadas.
 * 7. Proteções multi-tenant: CHECK de `admin_org` antes da 003 e bloqueio de
 *    auto-promoção/auto-rebaixamento em `public.membros_organizacao`.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const erros = [];

function registrarErro(mensagem) {
  erros.push(mensagem);
}

/**
 * Remove comentários SQL de linha (-- ...) e de bloco (/* ... *\/) preservando quebras de linha.
 * @param {string} sql
 */
function removerComentarios(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '');
}

/**
 * Normaliza espaços em branco e caixa para comparação de assinaturas SQL.
 * @param {string} texto
 */
function normalizarSql(texto) {
  return texto.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Divide uma lista de argumentos SQL em nível 0 de parênteses (ignorando vírgulas internas).
 * @param {string} argsBrutos
 */
function dividirArgumentosTopLevel(argsBrutos) {
  const partes = [];
  let atual = '';
  let profundidade = 0;
  let emAspasSimples = false;

  for (let i = 0; i < argsBrutos.length; i++) {
    const ch = argsBrutos[i];
    if (ch === "'" && argsBrutos[i - 1] !== '\\') {
      emAspasSimples = !emAspasSimples;
      atual += ch;
      continue;
    }
    if (!emAspasSimples) {
      if (ch === '(') profundidade++;
      else if (ch === ')') profundidade = Math.max(0, profundidade - 1);
      else if (ch === ',' && profundidade === 0) {
        partes.push(atual);
        atual = '';
        continue;
      }
    }
    atual += ch;
  }
  if (atual.trim()) partes.push(atual);
  return partes;
}

/**
 * Extrai apenas os tipos dos parâmetros de uma lista de argumentos SQL de função.
 * Ex.: `p_org_id UUID, p_limite INT DEFAULT 500` -> `uuid, integer`
 * @param {string} argsBrutos
 */
function extrairTiposArgumentos(argsBrutos) {
  const limpo = argsBrutos.trim();
  if (!limpo) return '';

  return dividirArgumentosTopLevel(limpo)
    .map((parte) => {
      let item = parte.trim();
      item = item.replace(/\bdefault\b[\s\S]*$/i, '').trim();
      item = item.replace(/^(?:in|out|inout|variadic)\s+/i, '').trim();
      const tokens = item.split(/\s+/);
      const tipo = tokens.length > 1 ? tokens.slice(1).join(' ') : tokens[0];
      const norm = normalizarSql(tipo);
      return norm === 'int' || norm === 'int4' ? 'integer' : norm;
    })
    .join(', ');
}

/**
 * Normaliza a cláusula `RETURNS ...` para comparação estável.
 * @param {string} retBruto
 */
function normalizarRetorno(retBruto) {
  return normalizarSql(retBruto)
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ');
}

/**
 * Extrai blocos `CREATE [OR REPLACE] FUNCTION ...` com suporte a parênteses aninhados nos parâmetros.
 * @param {string} sqlSemComentarios
 */
function extrairFuncoes(sqlSemComentarios) {
  const funcoes = [];
  const headerRegex =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*)\s*\(/gi;

  let match;
  while ((match = headerRegex.exec(sqlSemComentarios)) !== null) {
    const nomeCompleto = match[1];
    let pos = headerRegex.lastIndex;
    let profundidade = 1;
    let emAspasSimples = false;

    while (pos < sqlSemComentarios.length && profundidade > 0) {
      const ch = sqlSemComentarios[pos];
      if (ch === "'" && sqlSemComentarios[pos - 1] !== '\\') {
        emAspasSimples = !emAspasSimples;
      } else if (!emAspasSimples) {
        if (ch === '(') profundidade++;
        else if (ch === ')') profundidade--;
      }
      pos++;
    }

    if (profundidade !== 0) continue;

    const argsBrutos = sqlSemComentarios.slice(headerRegex.lastIndex, pos - 1);
    const restante = sqlSemComentarios.slice(pos);
    const corpoMatch = restante.match(
      /^\s*RETURNS\s+([\s\S]*?)\s+(?=LANGUAGE|AS\b|STABLE|IMMUTABLE|VOLATILE|SECURITY|SET\b)([\s\S]*?)\bAS\s+(\$[a-zA-Z0-9_]*\$)[\s\S]*?\3\s*;/i
    );
    if (!corpoMatch) continue;

    const [, retornoBruto, atributos] = corpoMatch;
    funcoes.push({
      nome: nomeCompleto.toLowerCase(),
      argsTipos: extrairTiposArgumentos(argsBrutos),
      retorno: normalizarRetorno(retornoBruto),
      atributos,
      ehSecurityDefiner: /\bSECURITY\s+DEFINER\b/i.test(atributos),
      ehTrigger: /^trigger$/i.test(normalizarRetorno(retornoBruto))
    });

    headerRegex.lastIndex = pos + corpoMatch[0].length;
  }
  return funcoes;
}

/**
 * Extrai instruções `REVOKE ... ON FUNCTION ... FROM ...;` e `GRANT EXECUTE ON FUNCTION ... TO ...;`.
 * @param {string} sqlSemComentarios
 */
function extrairPermissoesFuncoes(sqlSemComentarios) {
  const revokes = [];
  const grants = [];

  const revokeRegex =
    /REVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+FUNCTION\s+([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s+FROM\s+([^;]+);/gi;
  let m;
  while ((m = revokeRegex.exec(sqlSemComentarios)) !== null) {
    const roles = m[3]
      .split(',')
      .map((r) => normalizarSql(r))
      .filter(Boolean);
    revokes.push({
      chave: `${m[1].toLowerCase()}(${extrairTiposArgumentos(m[2])})`,
      roles: new Set(roles)
    });
  }

  const grantRegex =
    /GRANT\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+FUNCTION\s+([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s+TO\s+([^;]+);/gi;
  while ((m = grantRegex.exec(sqlSemComentarios)) !== null) {
    const roles = m[3]
      .split(',')
      .map((r) => normalizarSql(r))
      .filter(Boolean);
    grants.push({
      chave: `${m[1].toLowerCase()}(${extrairTiposArgumentos(m[2])})`,
      roles: new Set(roles)
    });
  }

  return { revokes, grants };
}

if (!fs.existsSync(MIGRATIONS_DIR)) {
  console.error('❌ Diretório migrations/ não encontrado.');
  process.exit(1);
}

const arquivos = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((nome) => nome.endsWith('.sql'))
  .sort();

if (arquivos.length === 0) {
  registrarErro('Nenhum arquivo .sql encontrado em migrations/.');
}

// 1. Validar nomenclatura e sequência numérica estrita (000, 001, 002, ...)
const padraoNome = /^(\d{3})_[a-z0-9_]+\.sql$/;
const numerosVistos = new Set();

arquivos.forEach((arquivo, idx) => {
  const match = arquivo.match(padraoNome);
  if (!match) {
    registrarErro(
      `[Ordem/Nome] "${arquivo}" não segue o padrão NNN_descricao.sql (ex.: 000_schema_inicial_perfis_escalas.sql). Arquivos com timestamp quebram a ordem lexicográfica.`
    );
    return;
  }

  const numero = Number(match[1]);
  if (numerosVistos.has(numero)) {
    registrarErro(`[Ordem] Prefixo numérico duplicado "${match[1]}" em "${arquivo}".`);
  }
  numerosVistos.add(numero);

  if (numero !== idx) {
    registrarErro(
      `[Ordem] Sequência numérica quebrada: esperado prefixo "${String(idx).padStart(3, '0')}", encontrado "${match[1]}" em "${arquivo}".`
    );
  }
});

if (!arquivos.includes('000_schema_inicial_perfis_escalas.sql')) {
  registrarErro('[Bootstrap] Arquivo obrigatório "000_schema_inicial_perfis_escalas.sql" não encontrado.');
}

// Estado agregado ao longo da execução sequencial das migrations
const assinaturasFuncoes = new Map(); // chave `schema.fn(tipos)` -> { retorno, arquivo }
const funcoesAtivas = new Set();
const selectPoliciesMembrosAtivas = new Set();
const storagePoliciesAtivas = new Map(); // nome -> { arquivo, corpo }
let adminOrgCheckDefinidoEm = null;
let policyUpdateMembrosFinal = null;
let vwEscalasFrotaUsaFuncao = false;
let grantUpdateMembrosRestritoColunas = false;
let triggerEscaladaMembrosPresente = false;

for (const arquivo of arquivos) {
  const caminho = path.join(MIGRATIONS_DIR, arquivo);
  const conteudoBruto = fs.readFileSync(caminho, 'utf8');
  const sql = removerComentarios(conteudoBruto);

  // 2. Validar cabeçalho -- MIGRATION: se presente
  const headerMatch = conteudoBruto.match(/^--\s*MIGRATION:\s*(\S+)/m);
  if (headerMatch && headerMatch[1] !== arquivo) {
    registrarErro(
      `[Cabeçalho] "${arquivo}" declara "-- MIGRATION: ${headerMatch[1]}", divergindo do nome do arquivo.`
    );
  }

  // 3. Validar artefatos obrigatórios da 000
  if (arquivo === '000_schema_inicial_perfis_escalas.sql') {
    const obrigatorios000 = [
      { termo: /CREATE\s+EXTENSION\s+IF\s+NOT\s+EXISTS\s+btree_gist\b/i, desc: 'extensão btree_gist' },
      { termo: /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.perfis\b/i, desc: 'tabela public.perfis' },
      { termo: /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.escalas\b/i, desc: 'tabela public.escalas' },
      { termo: /\bchk_perfis_dias_trabalho_range\b/i, desc: 'constraint chk_perfis_dias_trabalho_range' },
      { termo: /\bchk_perfis_dias_folga_range\b/i, desc: 'constraint chk_perfis_dias_folga_range' },
      { termo: /\bchk_perfis_posto_valido\b/i, desc: 'constraint chk_perfis_posto_valido' },
      { termo: /\bchk_escalas_datas_ordenadas\b/i, desc: 'constraint chk_escalas_datas_ordenadas' },
      { termo: /\bchk_escalas_dias_totais_positivo\b/i, desc: 'constraint chk_escalas_dias_totais_positivo' },
      { termo: /\bchk_escalas_tipo_valido\b/i, desc: 'constraint chk_escalas_tipo_valido' },
      { termo: /\bexcl_escalas_sem_sobreposicao_operacional\b/i, desc: 'exclusão excl_escalas_sem_sobreposicao_operacional' },
      { termo: /INSERT\s+INTO\s+storage\.buckets[\s\S]*?'avatars'/i, desc: 'criação do bucket avatars' }
    ];

    for (const item of obrigatorios000) {
      if (!item.termo.test(sql)) {
        registrarErro(`[Bootstrap 000] Falta ${item.desc} em "${arquivo}".`);
      }
    }
  }

  // Rastrear DROP FUNCTION para detectar sobrecargas obsoletas removidas
  const dropFnRegex =
    /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*;/gi;
  let dm;
  while ((dm = dropFnRegex.exec(sql)) !== null) {
    funcoesAtivas.delete(`${dm[1].toLowerCase()}(${extrairTiposArgumentos(dm[2])})`);
  }

  // 4 e 5. Validar funções SECURITY DEFINER, search_path, REVOKE/GRANT e assinaturas
  const funcoes = extrairFuncoes(sql);
  const { revokes, grants } = extrairPermissoesFuncoes(sql);

  for (const fn of funcoes) {
    const chave = `${fn.nome}(${fn.argsTipos})`;
    funcoesAtivas.add(chave);

    // Consistência de assinatura de retorno entre migrations
    if (assinaturasFuncoes.has(chave)) {
      const anterior = assinaturasFuncoes.get(chave);
      if (anterior.retorno !== fn.retorno) {
        registrarErro(
          `[Assinatura] Regressão em "${chave}": definida em "${anterior.arquivo}" como "RETURNS ${anterior.retorno}", mas alterada em "${arquivo}" para "RETURNS ${fn.retorno}".`
        );
      }
    } else {
      assinaturasFuncoes.set(chave, { retorno: fn.retorno, arquivo });
    }

    // Assinatura obrigatória de fn_obter_minhas_organizacoes_gestao()
    if (chave === 'public.fn_obter_minhas_organizacoes_gestao()') {
      const esperado = 'table(organizacao_id uuid)';
      if (fn.retorno !== esperado) {
        registrarErro(
          `[Assinatura] "${chave}" em "${arquivo}" deve retornar "RETURNS TABLE (organizacao_id UUID)", encontrado "RETURNS ${fn.retorno}".`
        );
      }
    }

    // Hardening de funções SECURITY DEFINER
    if (fn.ehSecurityDefiner) {
      const temSearchPathPadrao = /\bSET\s+search_path\s*=\s*public\s*,\s*pg_temp\b/i.test(fn.atributos);
      if (!temSearchPathPadrao) {
        registrarErro(
          `[SECURITY DEFINER] "${chave}" em "${arquivo}" deve declarar "SET search_path = public, pg_temp".`
        );
      }

      const revokesFn = revokes.filter((r) => r.chave === chave);
      const revogouPublic = revokesFn.some((r) => r.roles.has('public'));
      const revogouAnon = revokesFn.some((r) => r.roles.has('anon'));
      if (!revogouPublic || !revogouAnon) {
        registrarErro(
          `[Privilégios] "${chave}" (SECURITY DEFINER) em "${arquivo}" deve revogar privilégios de PUBLIC e anon via REVOKE ALL ON FUNCTION.`
        );
      }

      const grantsFn = grants.filter((g) => g.chave === chave);
      const concedeuAuthenticated = grantsFn.some((g) => g.roles.has('authenticated'));

      const ehManutencaoInterna = fn.ehTrigger || /\.fn_expurgar_/.test(fn.nome);
      if (ehManutencaoInterna) {
        const revogouAuthenticated = revokesFn.some((r) => r.roles.has('authenticated'));
        if (concedeuAuthenticated || !revogouAuthenticated) {
          registrarErro(
            `[Privilégios] Função interna SECURITY DEFINER "${chave}" em "${arquivo}" deve revogar PUBLIC, anon e authenticated (não conceder EXECUTE a authenticated).`
          );
        }
      } else if (!concedeuAuthenticated) {
        registrarErro(
          `[Privilégios] Função SECURITY DEFINER "${chave}" em "${arquivo}" deve conceder "GRANT EXECUTE ... TO authenticated".`
        );
      }
    }
  }

  // 6. Validar security_invoker = true em todas as views e ausência de bloqueio silencioso em vw_escalas_frota
  const viewRegex =
    /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*)([\s\S]*?)\bAS\s+(SELECT[\s\S]*?);/gi;
  let vm;
  while ((vm = viewRegex.exec(sql)) !== null) {
    const [, nomeView, clausulasView, corpoSelect] = vm;
    if (!/\bWITH\s*\([^)]*security_invoker\s*=\s*true[^)]*\)/i.test(clausulasView)) {
      registrarErro(
        `[View] "${nomeView}" em "${arquivo}" deve declarar "WITH (security_invoker = true)".`
      );
    }

    if (nomeView.toLowerCase() === 'public.vw_escalas_frota') {
      if (/\bFROM\s+public\.fn_listar_escalas_frota\s*\(\s*\)/i.test(corpoSelect)) {
        vwEscalasFrotaUsaFuncao = true;
      } else {
        vwEscalasFrotaUsaFuncao = false;
        registrarErro(
          `[View] "public.vw_escalas_frota" em "${arquivo}" deve consultar "public.fn_listar_escalas_frota()" para evitar bloqueio silencioso sob security_invoker = true.`
        );
      }
    }
  }

  // 7. Validar CHECK de admin_org, privilégios mínimos, trigger anti-escalada e policies de membros_organizacao
  const checkAdminRegex =
    /membros_organizacao_papel_check[\s\S]*?CHECK\s*\([\s\S]*?papel\s+IN\s*\(([^)]+)\)/gi;
  let cm;
  while ((cm = checkAdminRegex.exec(sql)) !== null) {
    const valores = cm[1].toLowerCase();
    if (valores.includes("'admin_org'")) {
      if (!adminOrgCheckDefinidoEm) adminOrgCheckDefinidoEm = arquivo;
    } else {
      registrarErro(
        `[CHECK] Constraint membros_organizacao_papel_check em "${arquivo}" não inclui o papel 'admin_org'.`
      );
    }
  }

  const grantMembrosRegex =
    /GRANT\s+([^;]+?)\s+ON\s+(?:TABLE\s+)?public\.membros_organizacao\s+TO\s+([^;]+);/gi;
  let gm;
  while ((gm = grantMembrosRegex.exec(sql)) !== null) {
    const privilegios = gm[1].toUpperCase();
    const destino = gm[2].toLowerCase();
    if (/\bauthenticated\b/.test(destino)) {
      if (/\b(INSERT|DELETE|ALL)\b/.test(privilegios)) {
        registrarErro(
          `[Privilégios] "${arquivo}" concede privilégio excessivo (${gm[1].trim()}) em public.membros_organizacao para authenticated; use apenas SELECT e UPDATE (papel, embarcacao).`
        );
      }
      if (/\bUPDATE\b/.test(privilegios)) {
        grantUpdateMembrosRestritoColunas = /\bUPDATE\s*\(\s*papel\s*,\s*embarcacao\s*\)/i.test(gm[1]);
      }
    }
  }

  if (
    /CREATE\s+TRIGGER\s+trg_membros_organizacao_bloquear_escalada_tenant\b[\s\S]*?BEFORE\s+UPDATE\s+ON\s+public\.membros_organizacao/i.test(
      sql
    )
  ) {
    triggerEscaladaMembrosPresente = true;
  }

  if (/CREATE\s+POLICY\s+"Gestores de RH podem gerenciar membros"/i.test(sql)) {
    registrarErro(
      `[RLS] "${arquivo}" recria a policy insegura "Gestores de RH podem gerenciar membros" (risco de auto-promoção para admin_org).`
    );
  }

  // Rastrear policies SELECT ativas em public.membros_organizacao em ordem de aparição
  const policyOpsRegex =
    /(DROP\s+POLICY\s+(?:IF\s+EXISTS\s+)?"([^"]+)"\s+ON\s+public\.membros_organizacao\s*;|CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+public\.membros_organizacao\s+FOR\s+SELECT\b[\s\S]*?;)/gi;
  let sm;
  while ((sm = policyOpsRegex.exec(sql)) !== null) {
    if (sm[2]) {
      selectPoliciesMembrosAtivas.delete(sm[2]);
    } else if (sm[3]) {
      selectPoliciesMembrosAtivas.add(sm[3]);
    }
  }

  const updatePolicyRegex =
    /CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+public\.membros_organizacao\s+FOR\s+UPDATE\b([\s\S]*?);/gi;
  let pm;
  while ((pm = updatePolicyRegex.exec(sql)) !== null) {
    const [, nomePolicy, corpoPolicy] = pm;
    policyUpdateMembrosFinal = { arquivo, nomePolicy, corpoPolicy };
    if (!/user_id\s*(?:<>|!=)\s*auth\.uid\(\)/i.test(corpoPolicy)) {
      registrarErro(
        `[RLS] Policy de UPDATE "${nomePolicy}" em "${arquivo}" deve bloquear auto-alteração com "user_id <> auth.uid()".`
      );
    }
  }

  // 8. Rastrear policies de storage.objects (bucket avatars)
  const storageOpsRegex =
    /(DROP\s+POLICY\s+(?:IF\s+EXISTS\s+)?"([^"]+)"\s+ON\s+storage\.objects\s*;|CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+storage\.objects\b([\s\S]*?);)/gi;
  let stm;
  while ((stm = storageOpsRegex.exec(sql)) !== null) {
    if (stm[2]) {
      storagePoliciesAtivas.delete(stm[2]);
    } else if (stm[3]) {
      storagePoliciesAtivas.set(stm[3], { arquivo, corpo: stm[4] });
    }
  }
}

// Verificar que o CHECK de admin_org existe antes da migration 003
if (!adminOrgCheckDefinidoEm) {
  registrarErro('[CHECK] Nenhuma migration define membros_organizacao_papel_check com o papel admin_org.');
} else if (adminOrgCheckDefinidoEm >= '003_') {
  registrarErro(
    `[Ordem/CHECK] O CHECK de admin_org só foi definido em "${adminOrgCheckDefinidoEm}", mas deve existir antes da migration 003.`
  );
}

if (!funcoesAtivas.has('public.fn_listar_escalas_frota(date, integer, uuid)')) {
  registrarErro(
    '[Frota RPC] Esperada função ativa "public.fn_listar_escalas_frota(date, integer, uuid)" com DISTINCT ON e filtro opcional p_organizacao_id.'
  );
}

if (
  funcoesAtivas.has('public.fn_listar_escalas_frota()') ||
  funcoesAtivas.has('public.fn_listar_escalas_frota(date, integer)')
) {
  registrarErro(
    '[Frota RPC] Sobrecarga antiga de "public.fn_listar_escalas_frota" continua ativa (remova com DROP FUNCTION IF EXISTS).'
  );
}

if (!funcoesAtivas.has('public.fn_expurgar_auditoria_exclusao_expirada(integer)')) {
  registrarErro(
    '[Auditoria/LGPD] Esperada função de retenção "public.fn_expurgar_auditoria_exclusao_expirada(integer)".'
  );
}

if (!vwEscalasFrotaUsaFuncao) {
  registrarErro('[View] "public.vw_escalas_frota" deve delegar a leitura da frota para "public.fn_listar_escalas_frota()".');
}

if (!grantUpdateMembrosRestritoColunas) {
  registrarErro(
    '[Privilégios] O GRANT de UPDATE final em public.membros_organizacao para authenticated deve ser restrito às colunas (papel, embarcacao).'
  );
}

if (!triggerEscaladaMembrosPresente) {
  registrarErro(
    '[Cross-Tenant] Trigger BEFORE UPDATE "trg_membros_organizacao_bloquear_escalada_tenant" em public.membros_organizacao não encontrado.'
  );
}

if (selectPoliciesMembrosAtivas.size !== 1) {
  registrarErro(
    `[RLS] Esperada exatamente 1 policy de SELECT ativa em public.membros_organizacao ao final das migrations, encontradas ${selectPoliciesMembrosAtivas.size}: ${[...selectPoliciesMembrosAtivas].join(', ') || 'nenhuma'}.`
  );
}

if (!policyUpdateMembrosFinal) {
  registrarErro('[RLS] Nenhuma policy de UPDATE com bloqueio de auto-rebaixamento encontrada para public.membros_organizacao.');
}

// Validar endurecimento final das policies de storage.objects (bucket avatars)
if (storagePoliciesAtivas.size === 0) {
  registrarErro('[Storage] Nenhuma policy ativa encontrada em storage.objects para o bucket avatars.');
} else {
  for (const [nomePolicy, info] of storagePoliciesAtivas.entries()) {
    if (!/array_length\s*\(\s*storage\.foldername\s*\(\s*name\s*\)\s*,\s*1\s*\)\s*=\s*1/i.test(info.corpo)) {
      registrarErro(
        `[Storage] Policy "${nomePolicy}" (definida em "${info.arquivo}") deve exigir "array_length(storage.foldername(name), 1) = 1".`
      );
    }
    if (!/name\s*~\s*\(\s*'\^'\s*\|\|\s*auth\.uid\(\)::text\s*\|\|\s*'\/avatar\\\.\(jpg\|jpeg\|png\|webp\)\$'\s*\)/i.test(info.corpo)) {
      registrarErro(
        `[Storage] Policy "${nomePolicy}" (definida em "${info.arquivo}") deve validar o caminho com regex estrita "^<auth.uid()>/avatar.(jpg|jpeg|png|webp)$".`
      );
    }
  }
}

if (erros.length > 0) {
  console.error('❌ Falha na validação de migrations SQL:\n');
  for (const erro of erros) {
    console.error(`  - ${erro}`);
  }
  process.exit(1);
}

console.log(
  `✅ ${arquivos.length} migrations validadas com sucesso (${arquivos.join(', ')}).`
);
console.log(
  `✅ ${assinaturasFuncoes.size} assinatura(s) de função verificada(s) sem regressão de SECURITY DEFINER, search_path ou privilégios.`
);
