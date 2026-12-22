// @ts-check
import {
  obterFilaPendente,
  obterTodasMutacoesFila,
  marcarStatusFila,
  reagendarTentativaFila,
  removerDaFila,
  confirmarEscalaSincronizada,
  removerEscalaLocal,
  salvarPerfilLocal,
  resetarStatusProcessando
} from './indexedDB.js';

import {
  obterSessaoAtual,
  salvarEscala,
  excluirEscalaPorId,
  atualizarPerfilUsuario
} from './supabaseClient.js';

export const SYNC_LOCK_NAME = 'diario_bordo_sync_lock';

let sincronizacaoEmAndamento = false;
let syncRequisitadoNovamente = false;
let pullExplicitoPendente = false;
let aguardandoLockExterno = false;
let syncEngineInicializado = false;
let geracaoSessao = 0;
/** @type {ReturnType<typeof setTimeout> | null} */
let timerRetry = null;

const CODIGOS_ERRO_NEGOCIO = new Set(['23P01', '23514', '23505', '23503', '42501', '22P02']);

/**
 * Cancela qualquer retry agendado por backoff exponencial.
 */
export function cancelarTimerRetry() {
  if (timerRetry) {
    clearTimeout(timerRetry);
    timerRetry = null;
  }
}

/**
 * Invalida o ciclo de sincronização atual (via geração de sessão) e cancela retries pendentes.
 * Impede que respostas de rede em voo sobrescrevam o IndexedDB após logout.
 * @returns {number} Nova geração de sessão
 */
export function abortarCicloSincronizacao() {
  geracaoSessao++;
  syncRequisitadoNovamente = false;
  pullExplicitoPendente = false;
  cancelarTimerRetry();
  return geracaoSessao;
}

/**
 * Executa resetarStatusProcessando() protegido por diario_bordo_sync_lock
 * apenas quando nenhum outro ciclo/aba detém o lock no momento.
 * @returns {Promise<number>}
 */
export async function recuperarItensProcessandoComLock() {
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks.request(
      SYNC_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return 0;
        return resetarStatusProcessando();
      }
    );
  }

  if (sincronizacaoEmAndamento) return 0;
  return resetarStatusProcessando();
}

/**
 * Aguarda exclusividade em diario_bordo_sync_lock (com timeout de segurança) para executar
 * operações críticas como logout/limpeza local sem corrida com o ciclo de sync.
 * @template T
 * @param {() => Promise<T>} tarefa
 * @param {{ abortarSyncAtual?: boolean, timeoutMs?: number }} [opcoes]
 * @returns {Promise<T>}
 */
export async function executarComLockSyncExclusivo(
  tarefa,
  { abortarSyncAtual = false, timeoutMs = 3000 } = {}
) {
  if (abortarSyncAtual) {
    abortarCicloSincronizacao();
  }

  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerTimeout = null;

    if (controller && timeoutMs > 0) {
      timerTimeout = setTimeout(() => {
        controller.abort();
      }, timeoutMs);
    }

    try {
      const opcoesLock = controller ? { signal: controller.signal } : {};
      return await navigator.locks.request(SYNC_LOCK_NAME, opcoesLock, async () => {
        if (timerTimeout) {
          clearTimeout(timerTimeout);
          timerTimeout = null;
        }
        return tarefa();
      });
    } catch (erro) {
      if (timerTimeout) {
        clearTimeout(timerTimeout);
        timerTimeout = null;
      }
      if (erro?.name === 'AbortError') {
        return tarefa();
      }
      throw erro;
    }
  }

  return tarefa();
}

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
 * Agenda reexecução imediata assim que o lock detido por outra aba/ciclo for liberado.
 * @param {number} geracaoChamada
 */
function agendarReexecucaoAposLockExterno(geracaoChamada) {
  if (aguardandoLockExterno || sincronizacaoEmAndamento) return;
  if (typeof navigator === 'undefined' || !('locks' in navigator) || !navigator.locks) return;

  aguardandoLockExterno = true;
  navigator.locks
    .request(SYNC_LOCK_NAME, async () => {
      aguardandoLockExterno = false;
      if (geracaoChamada !== geracaoSessao) return null;
      if (!syncRequisitadoNovamente || !navigator.onLine) return null;

      const pull = pullExplicitoPendente;
      syncRequisitadoNovamente = false;
      pullExplicitoPendente = false;
      return executarCicloSincronizacao({
        pullExplicito: pull,
        geracaoCiclo: geracaoChamada
      });
    })
    .then((resultadoCiclo) => {
      if (resultadoCiclo) {
        finalizarAposLock(resultadoCiclo, geracaoChamada);
      }
    })
    .catch((erro) => {
      aguardandoLockExterno = false;
      console.warn('[SyncEngine] Falha ao aguardar liberação do lock:', erro);
    });
}

/**
 * Emite sync:concluido fora do lock e dispara novo ciclo se alguma mutação chegou no fim do lock.
 * @param {{ sincronizados: number, errosNegocio: number, interrompidoPorRede: boolean, pullExplicito: boolean, abortado: boolean } | null} resultadoCiclo
 * @param {number} geracaoChamada
 */
function finalizarAposLock(resultadoCiclo, geracaoChamada) {
  if (!resultadoCiclo) return;
  if (geracaoChamada !== geracaoSessao || resultadoCiclo.abortado) return;

  if (typeof window !== 'undefined' && window.dispatchEvent) {
    window.dispatchEvent(
      new CustomEvent('sync:concluido', {
        detail: {
          sincronizados: resultadoCiclo.sincronizados,
          errosNegocio: resultadoCiclo.errosNegocio,
          interrompidoPorRede: resultadoCiclo.interrompidoPorRede,
          pullExplicito: resultadoCiclo.pullExplicito
        }
      })
    );
  }

  if (
    syncRequisitadoNovamente &&
    !resultadoCiclo.interrompidoPorRede &&
    geracaoChamada === geracaoSessao &&
    navigator.onLine
  ) {
    const novoPull = pullExplicitoPendente;
    syncRequisitadoNovamente = false;
    pullExplicitoPendente = false;
    queueMicrotask(() => {
      if (geracaoChamada === geracaoSessao && navigator.onLine) {
        processarFilaSincronizacao({ pullExplicito: novoPull });
      }
    });
  }
}

/**
 * Processa a fila de mutações pendentes sob exclusão mútua entre abas (Web Locks API).
 * @param {{ pullExplicito?: boolean }} [opcoes]
 */
export async function processarFilaSincronizacao(opcoes = {}) {
  if (!navigator.onLine) return;

  const pullExplicito = Boolean(opcoes?.pullExplicito);
  if (sincronizacaoEmAndamento) {
    syncRequisitadoNovamente = true;
    if (pullExplicito) pullExplicitoPendente = true;
    return;
  }

  const geracaoChamada = geracaoSessao;

  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    /** @type {{ sincronizados: number, errosNegocio: number, interrompidoPorRede: boolean, pullExplicito: boolean, abortado: boolean } | null} */
    let resultadoCiclo = null;

    await navigator.locks.request(
      SYNC_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          syncRequisitadoNovamente = true;
          if (pullExplicito) pullExplicitoPendente = true;
          agendarReexecucaoAposLockExterno(geracaoChamada);
          return;
        }
        resultadoCiclo = await executarCicloSincronizacao({
          pullExplicito,
          geracaoCiclo: geracaoChamada
        });
      }
    );

    finalizarAposLock(resultadoCiclo, geracaoChamada);
    return resultadoCiclo;
  }

  const resultadoCiclo = await executarCicloSincronizacao({
    pullExplicito,
    geracaoCiclo: geracaoChamada
  });
  finalizarAposLock(resultadoCiclo, geracaoChamada);
  return resultadoCiclo;
}

/**
 * Executa o ciclo de drenagem da fila em sequência cronológica estrita.
 * @param {{ pullExplicito?: boolean, geracaoCiclo?: number }} [opcoes]
 */
async function executarCicloSincronizacao({
  pullExplicito = false,
  geracaoCiclo = geracaoSessao
} = {}) {
  if (sincronizacaoEmAndamento) {
    syncRequisitadoNovamente = true;
    if (pullExplicito) pullExplicitoPendente = true;
    return null;
  }
  if (!navigator.onLine || geracaoCiclo !== geracaoSessao) return null;

  sincronizacaoEmAndamento = true;
  cancelarTimerRetry();

  let sincronizados = 0;
  let errosNegocio = 0;
  let interrompidoPorRede = false;
  let pullEfetivo = pullExplicito;
  let sessaoValidada = false;
  let abortado = false;

  try {
    do {
      syncRequisitadoNovamente = false;
      if (pullExplicitoPendente) {
        pullEfetivo = true;
        pullExplicitoPendente = false;
      }

      while (navigator.onLine) {
        if (geracaoCiclo !== geracaoSessao) {
          abortado = true;
          break;
        }

        const itensPendentes = await obterFilaPendente();
        if (geracaoCiclo !== geracaoSessao) {
          abortado = true;
          break;
        }

        const item = itensPendentes.at(0);
        if (!item) {
          break;
        }

        // Verifica sessão apenas quando há de fato mutações pendentes na fila
        if (!sessaoValidada) {
          const sessao = await obterSessaoAtual().catch(() => null);
          if (geracaoCiclo !== geracaoSessao) {
            abortado = true;
            break;
          }
          if (!sessao?.access_token) {
            interrompidoPorRede = true;
            if (typeof window !== 'undefined' && window.dispatchEvent) {
              window.dispatchEvent(new CustomEvent('sync:sessao_expirada'));
            }
            break;
          }
          sessaoValidada = true;
        }

        await marcarStatusFila(item.id, 'processando');
        if (geracaoCiclo !== geracaoSessao) {
          abortado = true;
          break;
        }

        try {
          const jaRemovidoNaTransacao = await despacharMutacao(item, geracaoCiclo);
          if (geracaoCiclo !== geracaoSessao) {
            abortado = true;
            break;
          }
          if (!jaRemovidoNaTransacao) {
            await removerDaFila(item.id);
          }
          sincronizados++;
        } catch (erro) {
          if (geracaoCiclo !== geracaoSessao) {
            abortado = true;
            break;
          }

          if (erro?.aguardarInsertTemp) {
            await marcarStatusFila(item.id, 'pendente');
            break;
          } else if (ehErroDeAutenticacao(erro)) {
            interrompidoPorRede = true;
            await marcarStatusFila(item.id, 'pendente');
            if (typeof window !== 'undefined' && window.dispatchEvent) {
              window.dispatchEvent(new CustomEvent('sync:sessao_expirada'));
            }
            break;
          } else if (ehErroDeRede(erro)) {
            interrompidoPorRede = true;
            const resBackoff = await reagendarTentativaFila(item.id, item.tentativas);
            if (geracaoCiclo !== geracaoSessao) {
              abortado = true;
              break;
            }
            const proximaTentativaEm = resBackoff && typeof resBackoff === 'object'
              ? resBackoff.proximaTentativaEm
              : Date.now() + 2000;
            const tempoEspera = Math.max(0, proximaTentativaEm - Date.now());

            cancelarTimerRetry();
            timerRetry = setTimeout(() => {
              timerRetry = null;
              if (geracaoCiclo === geracaoSessao) {
                processarFilaSincronizacao();
              }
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
    } while (
      syncRequisitadoNovamente &&
      !interrompidoPorRede &&
      !abortado &&
      geracaoCiclo === geracaoSessao &&
      navigator.onLine
    );
  } catch (erroFila) {
    console.error('[SyncEngine] Exceção ao processar fila:', erroFila);
  } finally {
    sincronizacaoEmAndamento = false;
  }

  return {
    sincronizados,
    errosNegocio,
    interrompidoPorRede,
    pullExplicito: pullEfetivo,
    abortado: abortado || geracaoCiclo !== geracaoSessao
  };
}

/**
 * Alias público para disparar a sincronização imediatamente após mutações locais
 * @param {{ pullExplicito?: boolean }} [opcoes]
 */
export function dispararSync(opcoes = {}) {
  return processarFilaSincronizacao(opcoes);
}

/**
 * Encaminha cada mutação para o método correspondente do Supabase.
 * Retorna `true` quando o item já foi removido da sync_queue na mesma transação atômica,
 * ou `false` quando o loop principal deve chamar `removerDaFila(item.id)`.
 * @param {Record<string, any>} item
 * @param {number} geracaoCiclo
 * @returns {Promise<boolean>}
 */
async function despacharMutacao(item, geracaoCiclo) {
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

      if (geracaoCiclo !== geracaoSessao) return true;

      if (!registroServidor?.id) {
        throw new Error('Servidor não retornou o registro de escala inserido.');
      }

      const confirmacao = await confirmarEscalaSincronizada(tempId, registroServidor, item.id);
      if (geracaoCiclo !== geracaoSessao) return true;

      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('sync:sucesso', {
            detail: {
              tabela: 'escalas',
              operacao: 'INSERT',
              tempId,
              registroServidor,
              temMutacaoPosterior: Boolean(confirmacao?.temMutacaoPosterior),
              temDeletePosterior: Boolean(confirmacao?.temDeletePosterior)
            }
          })
        );
      }
      return true;
    }

    if (operacao === 'UPDATE') {
      const idAlvo = payload.editId || payload.id;

      // Impede UPDATE em ID provisório temp_* antes do INSERT inicial ser confirmado
      if (typeof idAlvo === 'string' && idAlvo.startsWith('temp_')) {
        const todasMutacoes = await obterTodasMutacoesFila();
        const temInsertTemp = todasMutacoes.some(
          (m) =>
            m.id !== item.id &&
            m.tabela === 'escalas' &&
            m.operacao === 'INSERT' &&
            String(m.payload?.id ?? '') === idAlvo
        );
        if (temInsertTemp) {
          const erroAguardar = /** @type {any} */ (
            new Error('Aguardando confirmação do INSERT inicial antes de enviar UPDATE temporário.')
          );
          erroAguardar.aguardarInsertTemp = true;
          throw erroAguardar;
        }
        const erroOrfao = /** @type {any} */ (
          new Error('Registro temporário sem INSERT pendente para atualização no servidor.')
        );
        erroOrfao.code = '22P02';
        throw erroOrfao;
      }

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

      if (geracaoCiclo !== geracaoSessao) return true;

      if (!registroServidor?.id) {
        throw new Error('Servidor não retornou o registro de escala atualizado.');
      }

      const confirmacao = await confirmarEscalaSincronizada(idAlvo, registroServidor, item.id);
      if (geracaoCiclo !== geracaoSessao) return true;

      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('sync:sucesso', {
            detail: {
              tabela: 'escalas',
              operacao: 'UPDATE',
              tempId: idAlvo,
              registroServidor,
              temMutacaoPosterior: Boolean(confirmacao?.temMutacaoPosterior),
              temDeletePosterior: Boolean(confirmacao?.temDeletePosterior)
            }
          })
        );
      }
      return true;
    }

    if (operacao === 'DELETE') {
      const id = payload.id;
      if (typeof id === 'string' && id.startsWith('temp_')) {
        const todasMutacoes = await obterTodasMutacoesFila();
        const temInsertTemp = todasMutacoes.some(
          (m) =>
            m.id !== item.id &&
            m.tabela === 'escalas' &&
            m.operacao === 'INSERT' &&
            String(m.payload?.id ?? '') === id
        );
        if (temInsertTemp) {
          const erroAguardar = /** @type {any} */ (
            new Error('Aguardando confirmação do INSERT inicial antes de excluir registro temporário.')
          );
          erroAguardar.aguardarInsertTemp = true;
          throw erroAguardar;
        }
        if (geracaoCiclo !== geracaoSessao) return true;
        await removerEscalaLocal(id);
        return false;
      }

      await excluirEscalaPorId(id);
      if (geracaoCiclo !== geracaoSessao) return true;
      await removerEscalaLocal(id);

      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('sync:sucesso', {
            detail: {
              tabela: 'escalas',
              operacao: 'DELETE',
              tempId: id,
              registroServidor: null
            }
          })
        );
      }
      return false;
    }
  }

  if (tabela === 'perfis' && operacao === 'UPDATE') {
    const atualizado = await atualizarPerfilUsuario(payload.userId, payload.dados);
    if (geracaoCiclo !== geracaoSessao) return true;

    if (!atualizado) {
      throw new Error('Servidor não retornou o perfil atualizado.');
    }

    const todasMutacoes = await obterTodasMutacoesFila();
    if (geracaoCiclo !== geracaoSessao) return true;

    const temPerfilPosterior = todasMutacoes.some(
      (m) =>
        m.id !== item.id &&
        m.tabela === 'perfis' &&
        String(m.payload?.userId ?? m.payload?.id ?? '') === String(payload.userId ?? '')
    );

    if (!temPerfilPosterior) {
      await salvarPerfilLocal(payload.userId, atualizado);
    }

    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(
        new CustomEvent('sync:sucesso', {
          detail: {
            tabela: 'perfis',
            operacao: 'UPDATE',
            userId: payload.userId,
            registroServidor: atualizado,
            temMutacaoPosterior: temPerfilPosterior
          }
        })
      );
    }
    return false;
  }

  throw new Error(`Operação desconhecida na fila: ${tabela}.${operacao}`);
}

/**
 * Inicializa os gatilhos automáticos do SyncEngine de forma idempotente.
 * @param {{ dispararInicial?: boolean }} [opcoes]
 */
export function inicializarSyncEngine({ dispararInicial = false } = {}) {
  if (typeof window === 'undefined') return;

  if (!syncEngineInicializado) {
    syncEngineInicializado = true;

    window.addEventListener('online', () => {
      processarFilaSincronizacao({ pullExplicito: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        processarFilaSincronizacao();
      }
    });
  }

  if (dispararInicial && navigator.onLine) {
    processarFilaSincronizacao();
  }
}