// @ts-check
import {
  obterFilaPendente,
  marcarStatusFila,
  reagendarTentativaFila,
  removerDaFila,
  confirmarEscalaSincronizada,
  removerEscalaLocal,
  salvarPerfilLocal
} from './indexedDB.js';

import {
  obterSessaoAtual,
  salvarEscala,
  excluirEscalaPorId,
  atualizarPerfilUsuario
} from './supabaseClient.js';

let sincronizacaoEmAndamento = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let timerRetry = null;

const CODIGOS_ERRO_NEGOCIO = new Set(['23P01', '23514', '23505', '23503', '42501', '22P02']);

/**
 * Identifica falha de autenticação/sessão expirada após longo isolamento offline.
 * @param {any} erro
 * @returns {boolean}
 */
function ehErroDeAutenticacao(erro) {
  const status = Number(erro?.status || erro?.statusCode || 0);
  const codigo = String(erro?.code || '');
  const msg = String(erro?.message || erro || '').toLowerCase();

  return (
    status === 401 ||
    codigo === 'PGRST301' ||
    msg.includes('jwt expired') ||
    msg.includes('invalid refresh token') ||
    msg.includes('refresh_token_not_found') ||
    msg.includes('auth session missing')
  );
}

/**
 * Identifica se a falha decorre de conectividade ou erro transitório (429/5xx).
 * Apenas SQLSTATEs determinísticos de integridade/regra de negócio retornam false.
 * @param {any} erro
 * @returns {boolean}
 */
function ehErroDeRede(erro) {
  if (!navigator.onLine) return true;

  const codigo = String(erro?.code || '');
  if (codigo && CODIGOS_ERRO_NEGOCIO.has(codigo)) return false;

  const status = Number(erro?.status || erro?.statusCode || 0);
  if (status === 429 || status >= 500) return true;

  if (codigo) return false;

  const msg = String(erro?.message || erro || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('load failed') ||
    msg.includes('connection refused')
  );
}

/**
 * Processa a fila de mutações pendentes sob exclusão mútua entre abas (Web Locks API).
 */
export async function processarFilaSincronizacao() {
  if (!navigator.onLine) return;

  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks.request(
      'diario_bordo_sync_lock',
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return;
        return executarCicloSincronizacao();
      }
    );
  }

  return executarCicloSincronizacao();
}

/**
 * Executa o ciclo de drenagem da fila em sequência cronológica estrita.
 */
async function executarCicloSincronizacao() {
  if (sincronizacaoEmAndamento) return;
  if (!navigator.onLine) return;

  sincronizacaoEmAndamento = true;

  if (timerRetry) {
    clearTimeout(timerRetry);
    timerRetry = null;
  }

  let sincronizados = 0;
  let errosNegocio = 0;
  let interrompidoPorRede = false;

  try {
    const sessao = await obterSessaoAtual().catch(() => null);
    if (!sessao?.access_token) {
      interrompidoPorRede = true;
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('sync:sessao_expirada'));
      }
      return;
    }

    while (navigator.onLine) {
      const itensPendentes = await obterFilaPendente();
      const item = itensPendentes.at(0);
      if (!item) {
        break;
      }

      await marcarStatusFila(item.id, 'processando');

      try {
        const jaRemovidoNaTransacao = await despacharMutacao(item);
        if (!jaRemovidoNaTransacao) {
          await removerDaFila(item.id);
        }
        sincronizados++;
      } catch (erro) {
        if (ehErroDeAutenticacao(erro)) {
          interrompidoPorRede = true;
          await marcarStatusFila(item.id, 'pendente');
          if (typeof window !== 'undefined' && window.dispatchEvent) {
            window.dispatchEvent(new CustomEvent('sync:sessao_expirada'));
          }
          break;
        } else if (ehErroDeRede(erro)) {
          interrompidoPorRede = true;
          const resBackoff = await reagendarTentativaFila(item.id, item.tentativas);
          const proximaTentativaEm = resBackoff && typeof resBackoff === 'object'
            ? resBackoff.proximaTentativaEm
            : Date.now() + 2000;
          const tempoEspera = Math.max(0, proximaTentativaEm - Date.now());

          timerRetry = setTimeout(() => {
            processarFilaSincronizacao();
          }, tempoEspera);

          console.warn(`[SyncEngine] Queda de rede. Nova tentativa em ${Math.round(tempoEspera / 1000)}s`);
          break;
        } else {
          errosNegocio++;
          await marcarStatusFila(item.id, 'erro_negocio', erro);

          if (typeof window !== 'undefined' && window.dispatchEvent) {
            window.dispatchEvent(
              new CustomEvent('sync:erro_negocio', {
                detail: { item, erro }
              })
            );
          }
          console.error('[SyncEngine] Falha de regra de negócio:', erro);
        }
      }
    }
  } catch (erroFila) {
    console.error('[SyncEngine] Exceção ao processar fila:', erroFila);
  } finally {
    sincronizacaoEmAndamento = false;

    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(
        new CustomEvent('sync:concluido', {
          detail: {
            sincronizados,
            errosNegocio,
            interrompidoPorRede
          }
        })
      );
    }
  }
}

/**
 * Alias público para disparar a sincronização imediatamente após mutações locais
 */
export function dispararSync() {
  return processarFilaSincronizacao();
}

/**
 * Encaminha cada mutação para o método correspondente do Supabase.
 * Retorna `true` quando o item já foi removido da sync_queue na mesma transação atômica,
 * ou `false` quando o loop principal deve chamar `removerDaFila(item.id)`.
 * @param {Record<string, any>} item
 * @returns {Promise<boolean>}
 */
async function despacharMutacao(item) {
  const { tabela, operacao, payload } = item;

  if (tabela === 'escalas') {
    if (operacao === 'INSERT') {
      const tempId = payload.id;
      const registroServidor = await salvarEscala({
        editId: null,
        userId: payload.userId || payload.user_id,
        payload: {
          tipo: payload.tipo,
          data_inicio: payload.data_inicio,
          data_fim: payload.data_fim,
          dias_totais: payload.dias_totais,
          observacao: payload.observacao || null
        }
      });

      if (!registroServidor?.id) {
        throw new Error('Servidor não retornou o registro de escala inserido.');
      }

      await confirmarEscalaSincronizada(tempId, registroServidor, item.id);

      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('sync:sucesso', {
            detail: {
              tabela: 'escalas',
              operacao: 'INSERT',
              tempId,
              registroServidor
            }
          })
        );
      }
      return true;
    }

    if (operacao === 'UPDATE') {
      const idAlvo = payload.editId || payload.id;
      const registroServidor = await salvarEscala({
        editId: idAlvo,
        userId: payload.userId || payload.user_id,
        payload: {
          tipo: payload.tipo,
          data_inicio: payload.data_inicio,
          data_fim: payload.data_fim,
          dias_totais: payload.dias_totais,
          observacao: payload.observacao || null
        }
      });

      if (!registroServidor?.id) {
        throw new Error('Servidor não retornou o registro de escala atualizado.');
      }

      await confirmarEscalaSincronizada(idAlvo, registroServidor, item.id);

      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('sync:sucesso', {
            detail: {
              tabela: 'escalas',
              operacao: 'UPDATE',
              tempId: idAlvo,
              registroServidor
            }
          })
        );
      }
      return true;
    }

    if (operacao === 'DELETE') {
      const id = payload.id;
      if (typeof id === 'string' && id.startsWith('temp_')) {
        await removerEscalaLocal(id);
        return false;
      }

      await excluirEscalaPorId(id);
      await removerEscalaLocal(id);
      return false;
    }
  }

  if (tabela === 'perfis' && operacao === 'UPDATE') {
    const atualizado = await atualizarPerfilUsuario(payload.userId, payload.dados);
    if (!atualizado) {
      throw new Error('Servidor não retornou o perfil atualizado.');
    }
    await salvarPerfilLocal(payload.userId, atualizado);
    return false;
  }

  throw new Error(`Operação desconhecida na fila: ${tabela}.${operacao}`);
}

/**
 * Inicializa os gatilhos automáticos do SyncEngine
 */
export function inicializarSyncEngine() {
  if (typeof window === 'undefined') return;

  window.addEventListener('online', () => {
    processarFilaSincronizacao();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      processarFilaSincronizacao();
    }
  });

  if (navigator.onLine) {
    processarFilaSincronizacao();
  }
}