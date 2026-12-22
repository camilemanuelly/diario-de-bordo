// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  limparTodosCachesLocais,
  limparTokensAuthSupabaseLocal
} from '../js/storageCache.js';

function criarLocalStorageMock(inicial = {}) {
  const mapa = new Map(Object.entries(inicial));
  return {
    get length() {
      return mapa.size;
    },
    key(index) {
      return Array.from(mapa.keys())[index] ?? null;
    },
    getItem(chave) {
      return mapa.has(chave) ? mapa.get(chave) : null;
    },
    setItem(chave, valor) {
      mapa.set(chave, String(valor));
    },
    removeItem(chave) {
      mapa.delete(chave);
    },
    clear() {
      mapa.clear();
    }
  };
}

test('limparTokensAuthSupabaseLocal remove chaves sb-*-auth-token* e preserva chaves de terceiros', () => {
  const storage = criarLocalStorageMock({
    'sb-lnnsabfptrihvqxjsjet-auth-token': '{"access_token":"abc"}',
    'sb-lnnsabfptrihvqxjsjet-auth-token-code-verifier': 'verifier-123',
    'tema_sistema': 'dark'
  });

  const windowAnterior = globalThis.window;
  globalThis.window = { localStorage: storage };

  try {
    const removidas = limparTokensAuthSupabaseLocal();
    assert.equal(removidas, 2);
    assert.equal(storage.getItem('sb-lnnsabfptrihvqxjsjet-auth-token'), null);
    assert.equal(storage.getItem('sb-lnnsabfptrihvqxjsjet-auth-token-code-verifier'), null);
    assert.equal(storage.getItem('tema_sistema'), 'dark');
  } finally {
    globalThis.window = windowAnterior;
  }
});

test('limparTodosCachesLocais remove caches do app e tokens sb-*-auth-token do localStorage', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const storage = criarLocalStorageMock({
    [`diario_bordo_aviso_folga_dispensado_${userId}`]: '2026-12-21',
    [`diario_bordo_cache_perfil_${userId}`]: '{}',
    'sb-projref-auth-token': '{"access_token":"xyz"}',
    'chave_externa': 'manter'
  });

  const windowAnterior = globalThis.window;
  globalThis.window = { localStorage: storage };

  try {
    limparTodosCachesLocais(userId);
    assert.equal(storage.getItem(`diario_bordo_aviso_folga_dispensado_${userId}`), null);
    assert.equal(storage.getItem(`diario_bordo_cache_perfil_${userId}`), null);
    assert.equal(storage.getItem('sb-projref-auth-token'), null);
    assert.equal(storage.getItem('chave_externa'), 'manter');
  } finally {
    globalThis.window = windowAnterior;
  }
});
