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
  salvarEscala,
  excluirEscalaPorId,
  atualizarPerfilUsuario
} from './supabaseClient.js';

let sincronizacaoEmAndamento = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let timerRetry = null;

/**
 * Identifica se a falha decorre estritamente de falta de conectividade.
 * Se o erro contiver `code` (SQLSTATE do PostgreSQL), a requisição alcançou
 * o servidor e foi rejeitada por regra de negócio — portanto, NÃO é erro de rede.
 * @param {any} erro
 * @returns {boolean}
 */
function ehErroDeRede(erro) {
  if (!navigator.onLine) return true;
  if (erro?.code) return false;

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
 * Processa a fila de mutações pendentes em sequência cronológica estrita.
 * Re-consulta o próximo item pendente a cada iteração para respeitar compactações
 * ou substituições de ID ocorridas durante o ciclo, e emite `sync:concluido` ao final.
 */
export async function processarFilaSincronizacao() {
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
    while (navigator.onLine) {
      const itensPendentes = await obterFilaPendente();
      if (!itensPendentes.length) {
        break;
      }

      const item = itensPendentes[0];
      await marcarStatusFila(item.id, 'processando');

      try {
        await despacharMutacao(item);
        await removerDaFila(item.id);
        sincronizados++;
      } catch (erro) {
        if (ehErroDeRede(erro)) {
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
 * Encaminha cada mutação para o método correspondente do Supabase
 * @param {Record<string, any>} item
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

      await confirmarEscalaSincronizada(tempId, registroServidor);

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
      return;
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

      await confirmarEscalaSincronizada(idAlvo, registroServidor);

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
      return;
    }

    if (operacao === 'DELETE') {
      const id = payload.id;
      if (typeof id === 'string' && id.startsWith('temp_')) {
        await removerEscalaLocal(id);
        return;
      }

      await excluirEscalaPorId(id);
      await removerEscalaLocal(id);
      return;
    }
  }

  if (tabela === 'perfis' && operacao === 'UPDATE') {
    const atualizado = await atualizarPerfilUsuario(payload.userId, payload.dados);
    if (!atualizado) {
      throw new Error('Servidor não retornou o perfil atualizado.');
    }
    await salvarPerfilLocal(payload.userId, atualizado);
    return;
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