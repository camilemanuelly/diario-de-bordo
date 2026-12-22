// @ts-check
import { APP_CONFIG } from './config.js';

/**
 * Módulo exclusivo para preferências efêmeras de UI (flags diárias de sessão)
 * e limpeza completa de chaves do aplicativo no localStorage durante o logout.
 * A persistência estruturada de domínio (escalas, perfis, sync_queue) reside 100% no IndexedDB.
 */

/**
 * @param {string} chave
 * @returns {string | null}
 */
export function lerFlagStorage(chave) {
  try {
    return window.localStorage.getItem(chave);
  } catch {
    return null;
  }
}

/**
 * @param {string} chave
 * @param {string | null | undefined} valor
 * @returns {boolean}
 */
export function salvarFlagStorage(chave, valor) {
  try {
    if (valor === null || valor === undefined) {
      window.localStorage.removeItem(chave);
    } else {
      window.localStorage.setItem(chave, String(valor));
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} chave
 * @returns {boolean}
 */
export function removerFlagStorage(chave) {
  try {
    window.localStorage.removeItem(chave);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string | null | undefined} userId
 * @returns {string | null}
 */
export function lerAvisoFolgaVistoHoje(userId) {
  if (!userId) return null;
  return lerFlagStorage(`${APP_CONFIG.storageKeys.avisoFolgaDispensado}_${userId}`);
}

/**
 * @param {string | null | undefined} userId
 * @param {string} hojeIso
 * @returns {boolean}
 */
export function marcarAvisoFolgaVistoHoje(userId, hojeIso) {
  if (!userId) return false;
  return salvarFlagStorage(`${APP_CONFIG.storageKeys.avisoFolgaDispensado}_${userId}`, hojeIso);
}

/**
 * @param {string | null | undefined} userId
 * @returns {string | null}
 */
export function lerContinuaTrabalhandoHoje(userId) {
  if (!userId) return null;
  return lerFlagStorage(`${APP_CONFIG.storageKeys.continuaTrabalhandoHoje}_${userId}`);
}

/**
 * @param {string | null | undefined} userId
 * @param {string | null} hojeIso
 * @returns {boolean}
 */
export function salvarContinuaTrabalhandoHoje(userId, hojeIso) {
  if (!userId) return false;
  return salvarFlagStorage(`${APP_CONFIG.storageKeys.continuaTrabalhandoHoje}_${userId}`, hojeIso);
}

const REGEX_CHAVE_AUTH_SUPABASE = /^sb-.+-auth-token(?:$|[-.])/i;

/**
 * Remove chaves de sessão do Supabase (`sb-*-auth-token*`) do localStorage,
 * garantindo higienização mesmo em logout offline ou falha de rede.
 * @returns {number}
 */
export function limparTokensAuthSupabaseLocal() {
  let removidas = 0;
  try {
    const chavesParaRemover = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const chave = window.localStorage.key(i);
      if (chave && REGEX_CHAVE_AUTH_SUPABASE.test(chave)) {
        chavesParaRemover.push(chave);
      }
    }

    for (const chave of chavesParaRemover) {
      window.localStorage.removeItem(chave);
      removidas++;
    }
  } catch {
    // Ignora bloqueios de storage em modo privado restrito
  }
  return removidas;
}

/**
 * Remove todas as flags de UI, tokens do Supabase e eventuais resíduos legados do localStorage no logout seguro.
 * @param {string | null} [userId]
 */
export function limparTodosCachesLocais(userId = null) {
  if (userId) {
    removerFlagStorage(`${APP_CONFIG.storageKeys.avisoFolgaDispensado}_${userId}`);
    removerFlagStorage(`${APP_CONFIG.storageKeys.continuaTrabalhandoHoje}_${userId}`);
  }

  removerFlagStorage(APP_CONFIG.storageKeys.avisoFolgaDispensado);
  removerFlagStorage(APP_CONFIG.storageKeys.continuaTrabalhandoHoje);

  try {
    const prefixosApp = [
      APP_CONFIG.storageKeys.cachePerfilPrefix,
      APP_CONFIG.storageKeys.cacheEscalasPrefix,
      APP_CONFIG.storageKeys.avisoFolgaDispensado,
      APP_CONFIG.storageKeys.continuaTrabalhandoHoje,
      'diario_bordo_'
    ];

    const chavesParaRemover = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const chave = window.localStorage.key(i);
      if (
        chave &&
        (prefixosApp.some((prefixo) => chave.startsWith(prefixo)) ||
          REGEX_CHAVE_AUTH_SUPABASE.test(chave))
      ) {
        chavesParaRemover.push(chave);
      }
    }

    for (const chave of chavesParaRemover) {
      window.localStorage.removeItem(chave);
    }
  } catch {
    // Ignora bloqueios de storage em modo privado restrito
  }
}