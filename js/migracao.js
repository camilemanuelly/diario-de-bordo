// @ts-check
import { APP_CONFIG } from './config.js';
import {
  salvarPerfilLocal,
  salvarEscalasLocais,
  obterPerfilLocal,
  obterEscalasLocais
} from './indexedDB.js';
import { removerFlagStorage } from './storageCache.js';

const CHAVE_FLAG_MIGRADO = 'diario_bordo_migracao_idb_concluida_';

function lerEnvelopeLegado(chave) {
  try {
    const bruto = window.localStorage.getItem(chave);
    if (!bruto) return null;
    const parsed = JSON.parse(bruto);
    if (!parsed || typeof parsed !== 'object' || !('dados' in parsed)) return null;
    return {
      dados: parsed.dados,
      salvoEm: parsed.salvoEm || null
    };
  } catch {
    return null;
  }
}

function lerCachePerfil(userId) {
  if (!userId) return null;
  return lerEnvelopeLegado(`${APP_CONFIG.storageKeys.cachePerfilPrefix}${userId}`);
}

function lerCacheEscalas(userId) {
  if (!userId) return null;
  const envelope = lerEnvelopeLegado(`${APP_CONFIG.storageKeys.cacheEscalasPrefix}${userId}`);
  if (!envelope || !Array.isArray(envelope.dados)) return null;
  return envelope;
}

function limparCacheUsuario(userId) {
  if (!userId) return;
  removerFlagStorage(`${APP_CONFIG.storageKeys.cachePerfilPrefix}${userId}`);
  removerFlagStorage(`${APP_CONFIG.storageKeys.cacheEscalasPrefix}${userId}`);
}

/**
 * Migra os dados legados do localStorage para o IndexedDB de forma segura,
 * atômica e idempotente, preservando registros já existentes ou não sincronizados
 * no IndexedDB antes de limpar o cache legado.
 *
 * @param {string} userId Identificador único do usuário autenticado
 */
export async function migrarLocalStorageParaIndexedDB(userId) {
  if (!userId) return;

  try {
    // 1. Evita reexecuções desnecessárias (leitura protegida contra bloqueio de storage)
    const jaMigrado = window.localStorage.getItem(`${CHAVE_FLAG_MIGRADO}${userId}`);
    if (jaMigrado === 'true') {
      return;
    }

    const envelopePerfil = lerCachePerfil(userId);
    const envelopeEscalas = lerCacheEscalas(userId);

    const temPerfil = Boolean(envelopePerfil?.dados);
    const escalasLegadas = Array.isArray(envelopeEscalas?.dados)
      ? envelopeEscalas.dados.filter((e) => e && e.id !== undefined && e.id !== null)
      : [];
    const temEscalas = escalasLegadas.length > 0;

    // Se o localStorage estiver vazio para este usuário, apenas registra a flag e encerra
    if (!temPerfil && !temEscalas) {
      window.localStorage.setItem(`${CHAVE_FLAG_MIGRADO}${userId}`, 'true');
      return;
    }

    // 2. Persiste o perfil legado apenas se ainda não houver perfil gravado no IndexedDB
    if (temPerfil && envelopePerfil) {
      const perfilExistente = await obterPerfilLocal(userId);
      if (!perfilExistente) {
        await salvarPerfilLocal(userId, envelopePerfil.dados);
      }
    }

    // 3. Preserva qualquer escala já existente/não sincronizada no IndexedDB:
    //    migra exclusivamente registros ausentes no IDB.
    if (temEscalas) {
      const escalasExistentes = (await obterEscalasLocais(userId)) || [];
      const idsExistentes = new Set(escalasExistentes.map((e) => String(e.id)));
      const escalasParaMigrar = escalasLegadas.filter((e) => !idsExistentes.has(String(e.id)));

      if (escalasParaMigrar.length > 0) {
        await salvarEscalasLocais(userId, escalasParaMigrar, true);
      }
    }

    // 4. Validação de integridade estrita item a item antes de qualquer deleção
    const perfilGravado = temPerfil ? Boolean(await obterPerfilLocal(userId)) : true;

    let escalasValidas = true;
    if (temEscalas) {
      const escalasGravadas = (await obterEscalasLocais(userId)) || [];
      const idsNoIndexedDB = new Set(escalasGravadas.map((e) => String(e.id)));
      escalasValidas = escalasLegadas.every((e) => idsNoIndexedDB.has(String(e.id)));
    }

    // 5. Só apaga o localStorage e grava a flag após confirmar que os dados estão no IndexedDB
    if (perfilGravado && escalasValidas) {
      limparCacheUsuario(userId);
      window.localStorage.setItem(`${CHAVE_FLAG_MIGRADO}${userId}`, 'true');
    }
  } catch (erro) {
    console.error('Falha na migração segura para IndexedDB:', erro);

    // Emite evento para que a interface (ui.js / app.js) possa alertar o usuário sem travar o app
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('migracao:falha', {
        detail: { mensagem: 'Sincronização do armazenamento local pendente.' }
      }));
    }
  }
}