// @ts-check
const DB_NOME = 'diario_bordo_db';
const DB_VERSAO = 1;

/** @type {IDBDatabase | null} */
let conexaoDb = null;
/** @type {Promise<IDBDatabase> | null} */
let promessaAberturaDb = null;

/**
 * Extrai o erro real de eventos de erro/abort de transações IndexedDB.
 * @param {Event} event
 * @param {IDBTransaction} tx
 * @returns {any}
 */
function extrairErroTransacao(event, tx) {
  return /** @type {IDBRequest | null} */ (event?.target)?.error || tx?.error || new Error('Erro desconhecido na transação IndexedDB');
}

/**
 * Inicializa ou recupera a conexão com o IndexedDB compartilhando a mesma Promise
 * para chamadas concorrentes durante a abertura inicial.
 * @returns {Promise<IDBDatabase>}
 */
export function abrirBanco() {
  if (conexaoDb) return Promise.resolve(conexaoDb);
  if (promessaAberturaDb) return promessaAberturaDb;

  promessaAberturaDb = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NOME, DB_VERSAO);

    request.onupgradeneeded = (event) => {
      const db = /** @type {IDBOpenDBRequest} */ (event.target).result;

      // 1. Store de Perfis
      if (!db.objectStoreNames.contains('perfis')) {
        db.createObjectStore('perfis', { keyPath: 'userId' });
      }

      // 2. Store de Escalas
      if (!db.objectStoreNames.contains('escalas')) {
        const storeEscalas = db.createObjectStore('escalas', { keyPath: 'id' });
        storeEscalas.createIndex('idx_userId', 'userId', { unique: false });
        storeEscalas.createIndex('idx_data_inicio', 'data_inicio', { unique: false });
      }

      // 3. Store da Fila de Sincronização (Sync Queue)
      if (!db.objectStoreNames.contains('sync_queue')) {
        const storeQueue = db.createObjectStore('sync_queue', { keyPath: 'id', autoIncrement: true });
        storeQueue.createIndex('idx_timestamp', 'timestamp', { unique: false });
        storeQueue.createIndex('idx_status', 'status', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      const db = /** @type {IDBOpenDBRequest} */ (event.target).result;

      db.onversionchange = () => {
        db.close();
        conexaoDb = null;
        promessaAberturaDb = null;
      };

      db.onclose = () => {
        conexaoDb = null;
        promessaAberturaDb = null;
      };

      conexaoDb = db;
      resolve(conexaoDb);
    };

    request.onerror = (event) => {
      promessaAberturaDb = null;
      reject(new Error(`Erro ao abrir IndexedDB: ${/** @type {IDBOpenDBRequest} */ (event.target).error}`));
    };

    request.onblocked = () => {
      promessaAberturaDb = null;
      reject(new Error('Abertura do IndexedDB bloqueada por outra conexão ativa.'));
    };
  });

  return promessaAberturaDb;
}

/**
 * Executa uma transação genérica no IndexedDB encapsulada em Promise,
 * resolvendo exclusivamente em tx.oncomplete.
 * @param {string} storeName
 * @param {IDBTransactionMode} modo
 * @param {(store: IDBObjectStore) => IDBRequest | undefined} operacao
 * @returns {Promise<any>}
 */
async function executarTransacao(storeName, modo, operacao) {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, modo);
    const store = tx.objectStore(storeName);
    const request = operacao(store);

    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

// ==========================================
// OPERAÇÕES: PERFIS
// ==========================================

/**
 * @param {string} userId
 * @param {Record<string, any>} dadosPerfil
 */
export async function salvarPerfilLocal(userId, dadosPerfil) {
  if (!userId) return false;
  const registro = {
    userId,
    ...dadosPerfil,
    atualizadoEm: new Date().toISOString()
  };
  await executarTransacao('perfis', 'readwrite', (store) => store.put(registro));
  return true;
}

/**
 * @param {string} userId
 */
export async function obterPerfilLocal(userId) {
  if (!userId) return null;
  return executarTransacao('perfis', 'readonly', (store) => store.get(userId));
}

// ==========================================
// OPERAÇÕES: ESCALAS
// ==========================================

/**
 * @param {string} userId
 * @param {Record<string, any>[]} listaEscalas
 * @param {boolean} [sincronizado]
 */
export async function salvarEscalasLocais(userId, listaEscalas, sincronizado = true) {
  if (!userId || !Array.isArray(listaEscalas)) return false;
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('escalas', 'readwrite');
    const store = tx.objectStore('escalas');

    for (const escala of listaEscalas) {
      store.put({
        ...escala,
        userId,
        sincronizado: escala.sincronizado ?? sincronizado,
        atualizadoEmLocal: new Date().toISOString()
      });
    }

    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Substitui as escalas sincronizadas de um usuário no IndexedDB,
 * garantindo atomicamente que registros temp_, com erroNegocio,
 * sincronizado === false ou presentes na sync_queue nunca sejam apagados.
 * @param {string} userId
 * @param {Record<string, any>[]} listaReconciliada
 * @returns {Promise<boolean>}
 */
export async function substituirEscalasUsuarioLocal(userId, listaReconciliada) {
  if (!userId || !Array.isArray(listaReconciliada)) return false;
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['escalas', 'sync_queue'], 'readwrite');
    const escalasStore = tx.objectStore('escalas');
    const filaStore = tx.objectStore('sync_queue');
    const idsManter = new Set(listaReconciliada.map((e) => String(e.id)));

    const reqFila = filaStore.getAll();
    reqFila.onsuccess = () => {
      const itensFila = reqFila.result || [];
      /** @type {Set<string>} */
      const idsNaFila = new Set();
      for (const item of itensFila) {
        if (item.tabela !== 'escalas' || !item.payload) continue;
        if (item.payload.id !== undefined) idsNaFila.add(String(item.payload.id));
        if (item.payload.editId !== undefined) idsNaFila.add(String(item.payload.editId));
      }

      const index = escalasStore.index('idx_userId');
      const cursorReq = index.openCursor(IDBKeyRange.only(userId));
      /** @type {Set<string>} */
      const idsProtegidosEmCurso = new Set();

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const reg = cursor.value;
          const idStr = String(reg.id);
          const protegido =
            idStr.startsWith('temp_') ||
            Boolean(reg.erroNegocio) ||
            reg.sincronizado === false ||
            idsNaFila.has(idStr);

          if (protegido) {
            idsProtegidosEmCurso.add(idStr);
          } else if (!idsManter.has(idStr)) {
            cursor.delete();
          }
          cursor.continue();
          return;
        }

        for (const escala of listaReconciliada) {
          const idStr = String(escala.id);
          if (idsProtegidosEmCurso.has(idStr) && escala.sincronizado !== false && !escala.erroNegocio) {
            continue;
          }
          escalasStore.put({
            ...escala,
            userId,
            sincronizado: escala.sincronizado ?? true,
            atualizadoEmLocal: new Date().toISOString()
          });
        }
      };
    };

    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Remove atomicamente todas as escalas e as mutações de 'escalas' na sync_queue de um usuário
 * dentro de uma única transação readwrite (preservando mutações pendentes de 'perfis').
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function limparDadosUsuarioLocal(userId) {
  if (!userId) return false;
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['escalas', 'sync_queue'], 'readwrite');
    const escalasStore = tx.objectStore('escalas');
    const filaStore = tx.objectStore('sync_queue');

    const index = escalasStore.index('idx_userId');
    const cursorEscalas = index.openCursor(IDBKeyRange.only(userId));
    cursorEscalas.onsuccess = () => {
      const cursor = cursorEscalas.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };

    const cursorFila = filaStore.openCursor();
    cursorFila.onsuccess = () => {
      const cursor = cursorFila.result;
      if (!cursor) return;
      const item = cursor.value;
      const donoItem = item?.payload?.userId ?? item?.payload?.user_id;
      if (item?.tabela === 'escalas' && String(donoItem || '') === String(userId)) {
        cursor.delete();
      }
      cursor.continue();
    };

    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * @param {string} userId
 * @returns {Promise<Record<string, any>[]>}
 */
export async function obterEscalasLocais(userId) {
  if (!userId) return [];
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('escalas', 'readonly');
    const store = tx.objectStore('escalas');
    const index = store.index('idx_userId');
    const request = index.getAll(userId);
    /** @type {Record<string, any>[]} */
    let resultado = [];

    request.onsuccess = () => {
      resultado = request.result || [];
    };
    tx.oncomplete = () => resolve(resultado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * @param {string | number} id
 */
export async function removerEscalaLocal(id) {
  await executarTransacao('escalas', 'readwrite', (store) => store.delete(id));
  return true;
}

// ==========================================
// OPERAÇÕES: SYNC QUEUE (FILA COM COMPACTAÇÃO)
// ==========================================

/**
 * Extrai a chave lógica da entidade na fila para permitir compactação (squashing).
 * @param {'escalas' | 'perfis'} tabela
 * @param {Record<string, any>} payload
 * @returns {string}
 */
function extrairChaveAlvoFila(tabela, payload) {
  if (!payload) return '';
  if (tabela === 'perfis') {
    return String(payload.userId ?? payload.id ?? '');
  }
  return String(payload.editId ?? payload.id ?? '');
}

/**
 * Enfileira uma mutação com compactação atômica (Mutation Coalescing / Squashing):
 * - UPDATE em INSERT pendente -> merge in-place no INSERT
 * - DELETE em INSERT pendente -> cancela ambos (0 requisições enviadas)
 * - UPDATE em UPDATE pendente/erro -> merge in-place e reseta status para pendente
 * - DELETE em UPDATE pendente/erro -> substitui por DELETE com ID real
 *
 * @param {'escalas' | 'perfis'} tabela
 * @param {'INSERT' | 'UPDATE' | 'DELETE'} operacao
 * @param {Record<string, any>} payload
 * @returns {Promise<number | string | null>}
 */
export async function enfileirarMutacao(tabela, operacao, payload) {
  const db = await abrirBanco();
  const chaveAlvo = extrairChaveAlvoFila(tabela, payload);

  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const reqTodos = store.getAll();
    /** @type {number | string | null} */
    let resultadoId = null;

    reqTodos.onsuccess = () => {
      const itens = reqTodos.result || [];
      const candidatosExistentes = chaveAlvo
        ? itens.filter(
            (item) =>
              item.tabela === tabela &&
              (item.status === 'pendente' || item.status === 'erro_negocio') &&
              extrairChaveAlvoFila(item.tabela, item.payload) === chaveAlvo
          )
        : [];
      const existente =
        candidatosExistentes.find((item) => item.operacao === 'INSERT') ||
        candidatosExistentes[0] ||
        null;

      if (existente) {
        if (existente.operacao === 'INSERT' && operacao === 'UPDATE') {
          existente.payload = {
            ...existente.payload,
            ...payload,
            id: existente.payload.id
          };
          delete existente.payload.editId;
          existente.status = 'pendente';
          existente.tentativas = 0;
          delete existente.proximaTentativaEm;
          delete existente.ultimoErro;
          existente.timestamp = Date.now();
          store.put(existente);
          for (const extra of candidatosExistentes) {
            if (extra.id !== existente.id) store.delete(extra.id);
          }
          resultadoId = existente.id;
          return;
        }

        if (existente.operacao === 'INSERT' && operacao === 'DELETE') {
          for (const extra of candidatosExistentes) {
            store.delete(extra.id);
          }
          resultadoId = null;
          return;
        }

        if (existente.operacao === 'UPDATE' && operacao === 'UPDATE') {
          existente.payload = {
            ...existente.payload,
            ...payload,
            ...(tabela === 'perfis' && payload.dados
              ? { dados: { ...(existente.payload?.dados || {}), ...payload.dados } }
              : {})
          };
          existente.status = 'pendente';
          existente.tentativas = 0;
          delete existente.proximaTentativaEm;
          delete existente.ultimoErro;
          existente.timestamp = Date.now();
          store.put(existente);
          for (const extra of candidatosExistentes) {
            if (extra.id !== existente.id) store.delete(extra.id);
          }
          resultadoId = existente.id;
          return;
        }

        if (existente.operacao === 'UPDATE' && operacao === 'DELETE') {
          existente.operacao = 'DELETE';
          existente.payload = {
            id: payload.id ?? existente.payload.editId ?? existente.payload.id,
            userId: payload.userId ?? existente.payload.userId
          };
          existente.status = 'pendente';
          existente.tentativas = 0;
          delete existente.proximaTentativaEm;
          delete existente.ultimoErro;
          existente.timestamp = Date.now();
          store.put(existente);
          for (const extra of candidatosExistentes) {
            if (extra.id !== existente.id) store.delete(extra.id);
          }
          resultadoId = existente.id;
          return;
        }
      }

      const itemFila = {
        tabela,
        operacao,
        payload,
        timestamp: Date.now(),
        tentativas: 0,
        status: 'pendente'
      };
      const addReq = store.add(itemFila);
      addReq.onsuccess = () => {
        resultadoId = /** @type {number} */ (addReq.result);
      };
    };

    tx.oncomplete = () => resolve(resultadoId);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Remove da fila entradas retidas (inclusive com erro_negocio) associadas a um registro descartado.
 * @param {'escalas' | 'perfis'} tabela
 * @param {string | number} idAlvo
 * @returns {Promise<number>} Quantidade de itens removidos
 */
export async function removerMutacoesPorAlvo(tabela, idAlvo) {
  const chave = String(idAlvo ?? '');
  if (!chave) return 0;

  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const reqTodos = store.getAll();
    let removidos = 0;

    reqTodos.onsuccess = () => {
      const itens = reqTodos.result || [];
      for (const item of itens) {
        if (
          item.tabela === tabela &&
          item.status !== 'processando' &&
          extrairChaveAlvoFila(item.tabela, item.payload) === chave
        ) {
          store.delete(item.id);
          removidos++;
        }
      }
    };

    tx.oncomplete = () => resolve(removidos);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Retorna TODAS as mutações na sync_queue (incluindo itens em backoff ou erro_negocio)
 * para uso exclusivo da reconciliação Push-then-Pull e auditoria de conflitos.
 * @returns {Promise<Record<string, any>[]>}
 */
export async function obterTodasMutacoesFila() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const store = tx.objectStore('sync_queue');
    const request = store.index('idx_timestamp').getAll();
    /** @type {Record<string, any>[]} */
    let resultado = [];

    request.onsuccess = () => {
      resultado = request.result || [];
    };
    tx.oncomplete = () => resolve(resultado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Retorna os itens pendentes prontos para envio ordenados pelo timestamp.
 * Impede o despacho de UPDATE/DELETE com ID temp_* enquanto houver INSERT correspondente não confirmado.
 * @returns {Promise<Record<string, any>[]>}
 */
export async function obterFilaPendente() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const store = tx.objectStore('sync_queue');
    const index = store.index('idx_timestamp');
    const request = index.getAll();
    /** @type {Record<string, any>[]} */
    let pendentes = [];

    request.onsuccess = () => {
      const agora = Date.now();
      const itens = request.result || [];
      /** @type {Set<string>} */
      const tempIdsComInsertNaoConfirmado = new Set();

      for (const item of itens) {
        if (item.tabela === 'escalas' && item.operacao === 'INSERT') {
          const chaveInsert = extrairChaveAlvoFila(item.tabela, item.payload);
          if (chaveInsert.startsWith('temp_')) {
            tempIdsComInsertNaoConfirmado.add(chaveInsert);
          }
        }
      }

      pendentes = itens.filter((item) => {
        if (item.status !== 'pendente') return false;
        if (item.proximaTentativaEm && item.proximaTentativaEm > agora) return false;

        if (item.tabela === 'escalas' && (item.operacao === 'UPDATE' || item.operacao === 'DELETE')) {
          const chave = extrairChaveAlvoFila(item.tabela, item.payload);
          if (chave.startsWith('temp_') && tempIdsComInsertNaoConfirmado.has(chave)) {
            return false;
          }
        }

        return true;
      });
    };

    tx.oncomplete = () => resolve(pendentes);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * @param {number} id
 */
export async function removerDaFila(id) {
  await executarTransacao('sync_queue', 'readwrite', (store) => store.delete(id));
  return true;
}

/**
 * @param {number} id
 * @param {number} tentativasAtuais
 */
export async function incrementarTentativaFila(id, tentativasAtuais) {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const getReq = store.get(id);
    let atualizado = false;

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (item) {
        item.tentativas = (tentativasAtuais || item.tentativas) + 1;
        store.put(item);
        atualizado = true;
      }
    };

    tx.oncomplete = () => resolve(atualizado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

// ==========================================
// OPERAÇÕES: SYNC ENGINE
// ==========================================

/**
 * @param {number} id
 * @param {'pendente' | 'processando' | 'erro_negocio'} status
 * @param {any} [erroInfo]
 */
export async function marcarStatusFila(id, status, erroInfo = null) {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const getReq = store.get(id);
    let atualizado = false;

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return;

      item.status = status;
      if (erroInfo) {
        item.ultimoErro = String(erroInfo?.message || erroInfo);
      } else if (status === 'pendente') {
        delete item.ultimoErro;
      }
      store.put(item);
      atualizado = true;
    };

    tx.oncomplete = () => resolve(atualizado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Recoloca um item com erro_negocio de volta em 'pendente' para nova tentativa manual.
 * @param {number} id
 * @returns {Promise<boolean>}
 */
export async function recolocarItemFilaPendente(id) {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const getReq = store.get(id);
    let atualizado = false;

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return;

      item.status = 'pendente';
      item.tentativas = 0;
      delete item.proximaTentativaEm;
      delete item.ultimoErro;
      item.timestamp = Date.now();
      store.put(item);
      atualizado = true;
    };

    tx.oncomplete = () => resolve(atualizado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * @param {number} id
 * @param {number | null} [tentativasAtuais]
 */
export async function reagendarTentativaFila(id, tentativasAtuais = null) {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const getReq = store.get(id);
    /** @type {{ tentativas: number, proximaTentativaEm: number } | false} */
    let resultado = false;

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return;

      const tentativas = (tentativasAtuais ?? item.tentativas ?? 0) + 1;
      const delay = Math.min(Math.pow(2, tentativas) * 1000, 60_000);

      item.tentativas = tentativas;
      item.proximaTentativaEm = Date.now() + delay;
      item.status = 'pendente';
      store.put(item);
      resultado = { tentativas, proximaTentativaEm: item.proximaTentativaEm };
    };

    tx.oncomplete = () => resolve(resultado);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Confirma escala sincronizada e remove o item da sync_queue na MESMA transação atômica.
 * Antes de sobrescrever o registro local com o snapshot do servidor, verifica se existe
 * mutação posterior na sync_queue para o mesmo alvo (evitando perda de edições/exclusões em voo).
 * @param {string | number} tempId
 * @param {Record<string, any>} escalaServidor
 * @param {number | null} [queueItemId]
 * @returns {Promise<{ confirmado: boolean, temMutacaoPosterior: boolean, temDeletePosterior: boolean, idReal: string | number | null }>}
 */
export async function confirmarEscalaSincronizada(tempId, escalaServidor, queueItemId = null) {
  if (!tempId || !escalaServidor?.id) {
    return {
      confirmado: false,
      temMutacaoPosterior: false,
      temDeletePosterior: false,
      idReal: null
    };
  }
  const idReal = escalaServidor.id;
  const db = await abrirBanco();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(['escalas', 'sync_queue'], 'readwrite');
    const escalasStore = tx.objectStore('escalas');
    const filaStore = tx.objectStore('sync_queue');
    const tempStr = String(tempId);
    const realStr = String(idReal);
    let temMutacaoPosterior = false;
    let temDeletePosterior = false;

    const reqFila = filaStore.getAll();
    reqFila.onsuccess = () => {
      const itensFila = reqFila.result || [];

      for (const item of itensFila) {
        if (item.id === queueItemId) continue;
        if (item.tabela !== 'escalas' || !item.payload) continue;

        const payloadIdStr = item.payload.id !== undefined ? String(item.payload.id) : '';
        const payloadEditIdStr = item.payload.editId !== undefined ? String(item.payload.editId) : '';
        const mesmoAlvo =
          payloadIdStr === tempStr ||
          payloadEditIdStr === tempStr ||
          payloadIdStr === realStr ||
          payloadEditIdStr === realStr;

        if (!mesmoAlvo) continue;

        temMutacaoPosterior = true;
        if (item.operacao === 'DELETE') {
          temDeletePosterior = true;
        }

        if (tempStr !== realStr) {
          let alterado = false;
          if (payloadIdStr === tempStr) {
            item.payload.id = idReal;
            alterado = true;
          }
          if (payloadEditIdStr === tempStr) {
            item.payload.editId = idReal;
            alterado = true;
          }
          if (alterado) {
            filaStore.put(item);
          }
        }
      }

      if (queueItemId !== null) {
        filaStore.delete(queueItemId);
      }

      if (temDeletePosterior) {
        escalasStore.delete(tempId);
        if (tempId !== idReal) {
          escalasStore.delete(idReal);
        }
        return;
      }

      if (temMutacaoPosterior) {
        if (tempId !== idReal) {
          const reqLocal = escalasStore.get(tempId);
          reqLocal.onsuccess = () => {
            const registroLocal = reqLocal.result;
            escalasStore.delete(tempId);

            if (registroLocal) {
              escalasStore.put({
                ...registroLocal,
                id: idReal,
                userId: registroLocal.userId || escalaServidor.user_id || escalaServidor.userId,
                user_id: registroLocal.user_id || escalaServidor.user_id || escalaServidor.userId,
                sincronizado: false,
                atualizadoEmLocal: registroLocal.atualizadoEmLocal || new Date().toISOString()
              });
            } else {
              const reqReal = escalasStore.get(idReal);
              reqReal.onsuccess = () => {
                if (!reqReal.result) {
                  escalasStore.put({
                    ...escalaServidor,
                    userId: escalaServidor.user_id || escalaServidor.userId,
                    sincronizado: false,
                    atualizadoEmLocal: new Date().toISOString()
                  });
                }
              };
            }
          };
        }
        return;
      }

      if (tempId !== idReal) {
        escalasStore.delete(tempId);
      }

      escalasStore.put({
        ...escalaServidor,
        userId: escalaServidor.user_id || escalaServidor.userId,
        sincronizado: true,
        erroNegocio: false,
        motivoErroNegocio: null,
        atualizadoEmLocal: new Date().toISOString()
      });
    };

    tx.oncomplete = () =>
      resolve({
        confirmado: true,
        temMutacaoPosterior,
        temDeletePosterior,
        idReal
      });
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Crash recovery: itens que ficaram em 'processando' (aba fechada
 * no meio do envio) voltam para 'pendente' no próximo boot.
 * Idempotente: chamar múltiplas vezes é seguro.
 * @returns {Promise<number>}
 */
export async function resetarStatusProcessando() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    const store = tx.objectStore('sync_queue');
    const index = store.index('idx_status');
    const request = index.getAll('processando');
    let totalResetados = 0;

    request.onsuccess = () => {
      const itens = request.result || [];
      totalResetados = itens.length;
      for (const item of itens) {
        item.status = 'pendente';
        store.put(item);
      }
    };

    tx.oncomplete = () => resolve(totalResetados);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

// ==========================================
// OPERAÇÕES: HIGIENIZAÇÃO LGPD (LOGOUT)
// ==========================================

/**
 * Conta todos os itens na sync_queue que ainda não foram enviados
 * (incluindo itens em backoff ou com erro de negócio).
 * @returns {Promise<number>}
 */
export async function contarPendenciasSync() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const store = tx.objectStore('sync_queue');
    const request = store.count();
    let total = 0;

    request.onsuccess = () => {
      total = request.result || 0;
    };

    tx.oncomplete = () => resolve(total);
    tx.onerror = (e) => reject(extrairErroTransacao(e, tx));
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${extrairErroTransacao(e, tx)}`));
  });
}

/**
 * Remove todos os dados locais das stores do IndexedDB (usado no logout).
 * @returns {Promise<boolean>}
 */
export async function limparBancoLocal() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['escalas', 'perfis', 'sync_queue'], 'readwrite');
    tx.objectStore('escalas').clear();
    tx.objectStore('perfis').clear();
    tx.objectStore('sync_queue').clear();

    tx.oncomplete = () => {
      console.info('[IndexedDB] Stores de escalas, perfis e sync_queue limpos com sucesso.');
      resolve(true);
    };
    tx.onerror = (e) => {
      const erro = extrairErroTransacao(e, tx);
      console.error('[IndexedDB] Erro ao limpar stores locais:', erro);
      reject(erro);
    };
    tx.onabort = (e) => reject(new Error(`Transação abortada ao limpar IndexedDB: ${extrairErroTransacao(e, tx)}`));
  });
}