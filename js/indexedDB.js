// @ts-check
const DB_NOME = 'diario_bordo_db';
const DB_VERSAO = 1;

/** @type {IDBDatabase | null} */
let conexaoDb = null;

/**
 * Inicializa ou recupera a conexão com o IndexedDB
 * @returns {Promise<IDBDatabase>}
 */
export function abrirBanco() {
  if (conexaoDb) return Promise.resolve(conexaoDb);

  return new Promise((resolve, reject) => {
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
      conexaoDb = /** @type {IDBOpenDBRequest} */ (event.target).result;
      resolve(conexaoDb);
    };

    request.onerror = (event) => {
      reject(new Error(`Erro ao abrir IndexedDB: ${/** @type {IDBOpenDBRequest} */ (event.target).error}`));
    };
  });
}

/**
 * Executa uma transação genérica no IndexedDB encapsulada em Promise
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
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${/** @type {IDBRequest} */ (e.target).error}`));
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
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

      // Procura item compactável (não pode estar 'processando' em voo)
      const existente = chaveAlvo
        ? itens.find(
            (item) =>
              item.tabela === tabela &&
              (item.status === 'pendente' || item.status === 'erro_negocio') &&
              extrairChaveAlvoFila(item.tabela, item.payload) === chaveAlvo
          )
        : null;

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
          resultadoId = existente.id;
          return;
        }

        if (existente.operacao === 'INSERT' && operacao === 'DELETE') {
          store.delete(existente.id);
          resultadoId = null;
          return;
        }

        if (existente.operacao === 'UPDATE' && operacao === 'UPDATE') {
          existente.payload = {
            ...existente.payload,
            ...payload
          };
          existente.status = 'pendente';
          existente.tentativas = 0;
          delete existente.proximaTentativaEm;
          delete existente.ultimoErro;
          existente.timestamp = Date.now();
          store.put(existente);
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
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${/** @type {IDBRequest} */ (e.target).error}`));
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
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
  });
}

/**
 * Retorna os itens pendentes ordenados pelo timestamp
 * @returns {Promise<Record<string, any>[]>}
 */
export async function obterFilaPendente() {
  const db = await abrirBanco();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const store = tx.objectStore('sync_queue');
    const index = store.index('idx_timestamp');
    const request = index.getAll();

    request.onsuccess = () => {
      const agora = Date.now();
      const itens = request.result || [];
      resolve(
        itens.filter(
          (item) => item.status === 'pendente' && (!item.proximaTentativaEm || item.proximaTentativaEm <= agora)
        )
      );
    };
    request.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (item) {
        item.tentativas = (tentativasAtuais || item.tentativas) + 1;
        store.put(item);
      }
      resolve(true);
    };
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return resolve(false);
      item.status = status;
      if (erroInfo) {
        item.ultimoErro = String(erroInfo?.message || erroInfo);
      }
      store.put(item);
      resolve(true);
    };
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return resolve(false);
      const tentativas = (tentativasAtuais ?? item.tentativas ?? 0) + 1;
      const delay = Math.min(Math.pow(2, tentativas) * 1000, 60_000);
      item.tentativas = tentativas;
      item.proximaTentativaEm = Date.now() + delay;
      item.status = 'pendente';
      store.put(item);
      resolve({ tentativas, proximaTentativaEm: item.proximaTentativaEm });
    };
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
  });
}

/**
 * @param {string | number} tempId
 * @param {Record<string, any>} escalaServidor
 */
export async function confirmarEscalaSincronizada(tempId, escalaServidor) {
  if (!tempId || !escalaServidor?.id) return false;
  const idReal = escalaServidor.id;
  const db = await abrirBanco();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(['escalas', 'sync_queue'], 'readwrite');
    const escalasStore = tx.objectStore('escalas');
    const filaStore = tx.objectStore('sync_queue');

    if (tempId !== idReal) {
      escalasStore.delete(tempId);
    }

    escalasStore.put({
      ...escalaServidor,
      userId: escalaServidor.user_id || escalaServidor.userId,
      sincronizado: true,
      erroNegocio: false,
      atualizadoEmLocal: new Date().toISOString()
    });

    if (tempId !== idReal) {
      const cursorReq = filaStore.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const item = cursor.value;
        let alterado = false;
        if (item.payload) {
          if (item.payload.id === tempId) { item.payload.id = idReal; alterado = true; }
          if (item.payload.editId === tempId) { item.payload.editId = idReal; alterado = true; }
        }
        if (alterado) cursor.update(item);
        cursor.continue();
      };
    }

    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
    tx.onabort = (e) => reject(new Error(`Transação abortada: ${/** @type {IDBRequest} */ (e.target).error}`));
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

    request.onsuccess = () => {
      const itens = request.result || [];
      for (const item of itens) {
        item.status = 'pendente';
        store.put(item);
      }
      resolve(itens.length);
    };
    tx.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    request.onsuccess = () => resolve(request.result || 0);
    request.onerror = (e) => reject(/** @type {IDBRequest} */ (e.target).error);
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

    tx.onerror = () => {
      console.error('[IndexedDB] Erro ao limpar stores locais:', tx.error);
      reject(tx.error);
    };

    tx.onabort = () => reject(new Error(`Transação abortada ao limpar IndexedDB: ${tx.error}`));
  });
}