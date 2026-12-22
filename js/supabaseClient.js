// @ts-check
import { APP_CONFIG } from './config.js';

let clientInstance = null;

export function obterClienteSupabase() {
  if (clientInstance) return clientInstance;

  const sdk = /** @type {any} */ (window).supabase;
  if (!sdk || typeof sdk.createClient !== 'function') {
    throw new Error('SDK do Supabase não foi carregado na página.');
  }

  if (!APP_CONFIG.supabaseUrl?.startsWith('https://') || !APP_CONFIG.supabaseKey) {
    throw new Error('Configuração do Supabase inválida em js/config.js.');
  }

  clientInstance = sdk.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: window.localStorage
    }
  });

  return clientInstance;
}

export function traduzirErroSupabase(erro, mensagemPadrao = 'Ocorreu um erro inesperado.') {
  const texto = String(erro?.message || erro?.details || erro || '');
  const codigo = String(erro?.code || '');

  if (codigo === '23P01' || texto.includes('excl_escalas_sem_sobreposicao_operacional')) {
    return 'Já existe um registro de Porto, Embarque ou Folga nessas datas. Ajuste o período ou edite o lançamento existente.';
  }
  if (texto.includes('chk_escalas_datas_ordenadas') || texto.includes('anterior à data inicial')) {
    return 'A data final deve ser igual ou posterior à data inicial.';
  }
  if (texto.includes('chk_escalas_dias_totais_positivo')) {
    return 'A duração do período deve ser de pelo menos 1 dia.';
  }
  if (texto.includes('chk_escalas_dias_totais_limite') || texto.includes('período máximo por lançamento')) {
    return 'O período máximo por lançamento é de 366 dias.';
  }
  if (texto.includes('chk_escalas_observacao_tamanho')) {
    return 'A observação ultrapassa o limite máximo de 500 caracteres.';
  }
  if (
    texto.includes('chk_perfis_nome_exibicao_tamanho') ||
    texto.includes('chk_perfis_empresa_tamanho') ||
    texto.includes('chk_perfis_embarcacao_tamanho')
  ) {
    return 'Um dos campos de texto do perfil ultrapassa o limite de 120 caracteres.';
  }
  if (texto.includes('chk_perfis_avatar_url_formato') || texto.includes('chk_perfis_avatar_url_tamanho')) {
    return 'Caminho de foto de perfil inválido.';
  }
  if (texto.includes('chk_perfis_dias_trabalho_range') || texto.includes('chk_perfis_dias_folga_range')) {
    return `Os dias de trabalho e de folga da escala devem ficar entre ${APP_CONFIG.escalaPadrao.minDias} e ${APP_CONFIG.escalaPadrao.maxDias}.`;
  }
  if (texto.includes('chk_perfis_posto_valido')) {
    return 'Patente ou função inválida selecionada.';
  }
  if (texto.toLowerCase().includes('maximum allowed size') || texto.toLowerCase().includes('payload too large')) {
    return 'A imagem ultrapassa o limite máximo de 2 MB.';
  }
  if (texto.toLowerCase().includes('mime type') || texto.toLowerCase().includes('invalid file type')) {
    return 'Formato de imagem inválido. Use JPEG, PNG ou WebP.';
  }
  if (codigo === '42501' || texto.toLowerCase().includes('row-level security')) {
    return 'Sem permissão para realizar esta operação. Faça login novamente.';
  }

  return erro?.message || mensagemPadrao;
}

export function escutarMudancaAuth(callback) {
  const sb = obterClienteSupabase();
  return sb.auth.onAuthStateChange((event, session) => {
    callback(session, event);
  });
}

export async function obterSessaoAtual() {
  const sb = obterClienteSupabase();
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data?.session || null;
}

export async function entrarComSenha(email, password) {
  const sb = obterClienteSupabase();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

/**
 * @param {string} email
 * @param {string} password
 * @param {string} [nomeExibicao]
 */
export async function cadastrarComSenha(email, password, nomeExibicao = '') {
  const sb = obterClienteSupabase();
  const nomeLimpo = String(nomeExibicao || '').trim();
  const payload = nomeLimpo
    ? { email, password, options: { data: { nome_exibicao: nomeLimpo } } }
    : { email, password };
  const { data, error } = await sb.auth.signUp(payload);
  if (error) throw error;
  return data;
}

export async function enviarResetSenha(email, redirectTo = null) {
  const sb = obterClienteSupabase();
  const destino =
    redirectTo ||
    (typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}${window.location.pathname || '/'}`
      : undefined);
  const opcoes = destino ? { redirectTo: destino } : undefined;
  const { error } = await sb.auth.resetPasswordForEmail(email, opcoes);
  if (error) throw error;
}

export async function sairDaContaLocal() {
  const sb = obterClienteSupabase();
  const { error } = await sb.auth.signOut({ scope: 'local' });
  if (error) throw error;
}

export async function sairDaConta() {
  const sb = obterClienteSupabase();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const { error } = await sb.auth.signOut({ scope: 'local' });
    if (error) throw error;
    return;
  }

  try {
    const { error } = await sb.auth.signOut();
    if (error) throw error;
  } catch {
    const { error: erroLocal } = await sb.auth.signOut({ scope: 'local' });
    if (erroLocal) throw erroLocal;
  }
}

export async function atualizarUsuarioAuth(updates) {
  const sb = obterClienteSupabase();
  const { error } = await sb.auth.updateUser(updates);
  if (error) throw error;
}

export async function buscarOuCriarPerfil(user) {
  const sb = obterClienteSupabase();

  const { data, error } = await sb
    .from('perfis')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (error) throw error;
  if (data) return data;

  const perfilInicial = {
    id: user.id,
    nome_exibicao: user.user_metadata?.nome_exibicao || '',
    empresa: 'Atem',
    dias_trabalho: APP_CONFIG.escalaPadrao.diasTrabalho,
    dias_folga: APP_CONFIG.escalaPadrao.diasFolga
  };

  const { data: criado, error: erroInsert } = await sb
    .from('perfis')
    .insert([perfilInicial])
    .select()
    .maybeSingle();

  if (erroInsert) throw erroInsert;
  return criado || perfilInicial;
}

export async function atualizarPerfilUsuario(userId, payload) {
  const sb = obterClienteSupabase();
  const { data, error } = await sb
    .from('perfis')
    .update(payload)
    .eq('id', userId)
    .select()
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function prepararImagemAvatar(arquivo) {
  if (!arquivo) return null;

  const { maxBytes, maxDimensao, mimePermitidos } = APP_CONFIG.avatar;
  if (!mimePermitidos.includes(arquivo.type)) {
    throw new Error('Formato de imagem inválido. Use JPEG, PNG ou WebP.');
  }

  const bitmap = await createImageBitmap(arquivo);
  let largura = bitmap.width;
  let altura = bitmap.height;

  if (largura > maxDimensao || altura > maxDimensao) {
    if (largura >= altura) {
      altura = Math.round((altura * maxDimensao) / largura);
      largura = maxDimensao;
    } else {
      largura = Math.round((largura * maxDimensao) / altura);
      altura = maxDimensao;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, largura);
  canvas.height = Math.max(1, altura);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (typeof bitmap.close === 'function') bitmap.close();
    throw new Error('Não foi possível processar a imagem neste navegador.');
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (typeof bitmap.close === 'function') bitmap.close();

  const formatoSaida = arquivo.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  const extensaoSaida = formatoSaida === 'image/webp' ? 'webp' : 'jpg';

  let qualidade = 0.86;
  let blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, formatoSaida, qualidade)
  );

  while (blob && blob.size > maxBytes && qualidade > 0.45) {
    qualidade = Number((qualidade - 0.1).toFixed(2));
    blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, formatoSaida, qualidade)
    );
  }

  if (!blob || blob.size > maxBytes) {
    throw new Error('Não foi possível reduzir a imagem para até 2 MB. Escolha uma foto menor.');
  }

  return { blob, ext: extensaoSaida, contentType: formatoSaida };
}

const REGEX_CAMINHO_AVATAR =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/avatar\.(jpg|jpeg|png|webp)$/i;

/**
 * Normaliza e valida um caminho relativo ou URL do bucket privado `avatars`.
 * Rejeita path traversal (`..`), URLs fora do projeto/bucket e nomes inválidos.
 * @param {string | null | undefined} valor
 * @returns {string | null}
 */
export function normalizarCaminhoAvatar(valor) {
  if (!valor || typeof valor !== 'string') return null;

  const bruto = valor.trim();
  if (
    !bruto ||
    bruto.startsWith('//') ||
    bruto.includes('..') ||
    bruto.includes('\\') ||
    bruto.includes('\0') ||
    /%(?:2e|2f|5c)/i.test(bruto)
  ) {
    return null;
  }

  let candidato = bruto;

  if (/^[a-z][a-z0-9+.-]*:/i.test(bruto)) {
    let urlParsed;
    let origemEsperada;
    try {
      urlParsed = new URL(bruto);
      origemEsperada = new URL(APP_CONFIG.supabaseUrl).origin;
    } catch {
      return null;
    }

    if ((urlParsed.protocol !== 'https:' && urlParsed.protocol !== 'http:') || urlParsed.origin !== origemEsperada) {
      return null;
    }

    const matchBucket = urlParsed.pathname.match(
      /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/avatars\/(.+)$/
    );
    if (!matchBucket || !matchBucket[1]) {
      return null;
    }

    candidato = matchBucket[1];
  } else {
    candidato = (bruto.split('?')[0] || '').split('#')[0] || '';
    candidato = candidato.replace(/^\/+/, '');
  }

  let decodificado;
  try {
    decodificado = decodeURIComponent(candidato);
  } catch {
    return null;
  }

  if (
    !decodificado ||
    decodificado.includes('..') ||
    decodificado.includes('\\') ||
    decodificado.includes('\0') ||
    decodificado.startsWith('/')
  ) {
    return null;
  }

  if (!REGEX_CAMINHO_AVATAR.test(decodificado)) {
    return null;
  }

  return decodificado;
}

export async function obterUrlAssinadaAvatar(avatarRef, segundosExpiracao = 3600) {
  if (!avatarRef) return null;

  if (avatarRef.startsWith('data:') || avatarRef.startsWith('blob:')) {
    return avatarRef;
  }

  const caminhoRelativo = normalizarCaminhoAvatar(avatarRef);
  if (!caminhoRelativo) return null;

  const sb = obterClienteSupabase();
  const { data, error } = await sb.storage
    .from('avatars')
    .createSignedUrl(caminhoRelativo, segundosExpiracao);

  if (error) {
    console.warn('[Avatar] Falha ao gerar URL assinada:', error);
    return null;
  }

  return data?.signedUrl || null;
}

export async function uploadAvatarUsuario(userId, arquivo) {
  const sb = obterClienteSupabase();
  const imagemPronta = await prepararImagemAvatar(arquivo);
  if (!imagemPronta) {
    throw new Error('Selecione uma imagem válida para enviar.');
  }
  const caminhoArquivo = `${userId}/avatar.${imagemPronta.ext}`;

  const { error: uploadError } = await sb.storage
    .from('avatars')
    .upload(caminhoArquivo, imagemPronta.blob, {
      upsert: true,
      contentType: imagemPronta.contentType
    });

  if (uploadError) throw uploadError;

  const candidatosAntigos = ['png', 'jpg', 'jpeg', 'webp']
    .filter((ext) => ext !== imagemPronta.ext)
    .map((ext) => `${userId}/avatar.${ext}`);

  if (candidatosAntigos.length > 0) {
    try {
      const { error: removeError } = await sb.storage
        .from('avatars')
        .remove(candidatosAntigos);
      if (removeError) {
        console.warn('[Avatar] Falha ao remover extensões antigas do avatar:', removeError);
      }
    } catch (erroLimpeza) {
      console.warn('[Avatar] Erro ao limpar extensões antigas do avatar:', erroLimpeza);
    }
  }

  return caminhoArquivo;
}

/**
 * @param {string | null} [organizacaoId]
 */
export async function listarEscalasFrota(organizacaoId = null) {
  const sb = obterClienteSupabase();
  const limiteInicio = new Date(Date.now() - 180 * 86_400_000).toISOString().slice(0, 10);

  /** @type {{ p_limite_inicio: string, p_limite: number, p_organizacao_id?: string }} */
  const params = {
    p_limite_inicio: limiteInicio,
    p_limite: 500
  };
  if (organizacaoId) {
    params.p_organizacao_id = organizacaoId;
  }

  const { data, error } = await sb.rpc('fn_listar_escalas_frota', params);

  if (error) throw error;
  return data || [];
}

/**
 * Retorna os vínculos de gestão ('comandante', 'rh' ou 'admin_org') do usuário logado.
 * Retorna array vazio se o usuário for apenas tripulante comum.
 * @param {string} userId
 */
export async function obterVinculosGestaoUsuario(userId) {
  if (!userId) return [];
  const sb = obterClienteSupabase();

  const { data, error } = await sb
    .from('membros_organizacao')
    .select('id, organizacao_id, papel, embarcacao, organizacoes(nome)')
    .eq('user_id', userId)
    .in('papel', ['comandante', 'rh', 'admin_org']);

  if (error) {
    console.warn('[Gestão] Falha ao consultar vínculos de gestão:', error);
    return [];
  }

  return data || [];
}

export async function listarEscalasUsuario() {
  const sb = obterClienteSupabase();
  const { data, error } = await sb
    .from('escalas')
    .select('*')
    .order('data_inicio', { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function salvarEscala({ editId, payload, userId }) {
  const sb = obterClienteSupabase();

  if (editId) {
    const { data, error } = await sb
      .from('escalas')
      .update(payload)
      .eq('id', editId)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data;
  }

  const { data, error } = await sb
    .from('escalas')
    .insert([{ ...payload, user_id: userId }])
    .select()
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function excluirEscalaPorId(id) {
  const sb = obterClienteSupabase();
  const { error } = await sb.from('escalas').delete().eq('id', id);
  if (error) throw error;
}

export async function limparEscalasUsuario(userId) {
  const sb = obterClienteSupabase();
  const { error } = await sb.from('escalas').delete().eq('user_id', userId);
  if (error) throw error;
}

/**
 * @typedef {Object} MembroEquipe
 * @property {string} membro_id
 * @property {string} organizacao_id
 * @property {string} user_id
 * @property {'tripulante' | 'comandante' | 'rh' | 'admin_org'} papel
 * @property {string | null} embarcacao
 * @property {string | null} nome_exibicao
 * @property {string | null} posto
 * @property {string | null} empresa
 */

/**
 * Lista os membros vinculados a uma organização para o Admin da Organização.
 * @param {string} organizacaoId
 * @returns {Promise<MembroEquipe[]>}
 */
export async function listarMembrosEquipe(organizacaoId) {
  if (!organizacaoId) return [];
  const sb = obterClienteSupabase();
  const { data, error } = await sb
    .from('vw_equipe_organizacao')
    .select('*')
    .eq('organizacao_id', organizacaoId)
    .order('nome_exibicao', { ascending: true });

  if (error) throw error;
  return /** @type {MembroEquipe[]} */ (data || []);
}

/**
 * Atualiza o papel de acesso de um membro da organização.
 * @param {string} membroId
 * @param {'tripulante' | 'comandante' | 'rh' | 'admin_org'} novoPapel
 */
export async function atualizarPapelMembro(membroId, novoPapel) {
  const sb = obterClienteSupabase();
  const { error } = await sb
    .from('membros_organizacao')
    .update({ papel: novoPapel })
    .eq('id', membroId);

  if (error) throw error;
}