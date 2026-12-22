// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarCaminhoAvatar, traduzirErroSupabase } from '../js/supabaseClient.js';
import { APP_CONFIG } from '../js/config.js';

const UUID_VALIDO = '11111111-1111-4111-8111-111111111111';
const OUTRO_UUID = '22222222-2222-4222-8222-222222222222';

test('normalizarCaminhoAvatar aceita caminhos relativos válidos no padrão <uuid>/avatar.(jpg|jpeg|png|webp)', () => {
  assert.equal(
    normalizarCaminhoAvatar(`${UUID_VALIDO}/avatar.jpg`),
    `${UUID_VALIDO}/avatar.jpg`
  );
  assert.equal(
    normalizarCaminhoAvatar(`/${UUID_VALIDO}/avatar.webp?v=123`),
    `${UUID_VALIDO}/avatar.webp`
  );
  assert.equal(
    normalizarCaminhoAvatar(`${UUID_VALIDO}/avatar.png`),
    `${UUID_VALIDO}/avatar.png`
  );
  assert.equal(
    normalizarCaminhoAvatar(`${UUID_VALIDO}/avatar.jpeg#frag`),
    `${UUID_VALIDO}/avatar.jpeg`
  );
});

test('normalizarCaminhoAvatar aceita URLs do próprio projeto dentro do bucket avatars', () => {
  const base = APP_CONFIG.supabaseUrl.replace(/\/+$/, '');
  assert.equal(
    normalizarCaminhoAvatar(`${base}/storage/v1/object/public/avatars/${UUID_VALIDO}/avatar.jpg?t=99`),
    `${UUID_VALIDO}/avatar.jpg`
  );
  assert.equal(
    normalizarCaminhoAvatar(`${base}/storage/v1/object/sign/avatars/${UUID_VALIDO}/avatar.webp?token=abc`),
    `${UUID_VALIDO}/avatar.webp`
  );
  assert.equal(
    normalizarCaminhoAvatar(`${base}/storage/v1/object/authenticated/avatars/${UUID_VALIDO}/avatar.png`),
    `${UUID_VALIDO}/avatar.png`
  );
});

test('normalizarCaminhoAvatar rejeita path traversal (..), codificações maliciosas e subpastas', () => {
  assert.equal(normalizarCaminhoAvatar(`../${OUTRO_UUID}/avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}/../${OUTRO_UUID}/avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}/%2e%2e/${OUTRO_UUID}/avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}/subpasta/avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}\\avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}/avatar.svg`), null);
  assert.equal(normalizarCaminhoAvatar(`${UUID_VALIDO}/outro.jpg`), null);
  assert.equal(normalizarCaminhoAvatar('pasta-nao-uuid/avatar.jpg'), null);
});

test('normalizarCaminhoAvatar rejeita URLs externas, outros buckets e esquemas inseguros', () => {
  const base = APP_CONFIG.supabaseUrl.replace(/\/+$/, '');
  assert.equal(
    normalizarCaminhoAvatar(`https://evil.example.com/storage/v1/object/public/avatars/${UUID_VALIDO}/avatar.jpg`),
    null
  );
  assert.equal(
    normalizarCaminhoAvatar(`${base}/storage/v1/object/public/outro-bucket/${UUID_VALIDO}/avatar.jpg`),
    null
  );
  assert.equal(
    normalizarCaminhoAvatar(`${base}/storage/v1/object/public/avatars/${UUID_VALIDO}/%2e%2e/${OUTRO_UUID}/avatar.jpg`),
    null
  );
  assert.equal(normalizarCaminhoAvatar(`//evil.example.com/avatars/${UUID_VALIDO}/avatar.jpg`), null);
  assert.equal(normalizarCaminhoAvatar('javascript:alert(1)'), null);
  assert.equal(normalizarCaminhoAvatar(''), null);
  assert.equal(normalizarCaminhoAvatar(null), null);
});

test('enviarResetSenha envia redirectTo baseado na URL atual, escutarMudancaAuth repassa evento e sairDaConta faz fallback local', async () => {
  const chamadasReset = [];
  const chamadasSignOut = [];
  let listenerRegistrado = null;

  const windowAnterior = globalThis.window;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  globalThis.window = {
    location: {
      origin: 'https://camilemanuelly.github.io',
      pathname: '/diario-de-bordo/'
    },
    localStorage: {},
    supabase: {
      createClient() {
        return {
          auth: {
            onAuthStateChange(cb) {
              listenerRegistrado = cb;
              return { data: { subscription: { unsubscribe() {} } } };
            },
            async resetPasswordForEmail(email, options) {
              chamadasReset.push({ email, options });
              return { error: null };
            },
            async signOut(options) {
              chamadasSignOut.push(options || { scope: 'global' });
              if (!options?.scope || options.scope === 'global') {
                return { error: new Error('network error') };
              }
              return { error: null };
            }
          }
        };
      }
    }
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true }
  });

  try {
    const mod = await import(`../js/supabaseClient.js?case=${Date.now()}`);
    await mod.enviarResetSenha('tripulante@teste.com');
    assert.equal(chamadasReset.length, 1);
    assert.equal(chamadasReset[0].email, 'tripulante@teste.com');
    assert.equal(chamadasReset[0].options?.redirectTo, 'https://camilemanuelly.github.io/diario-de-bordo/');

    const eventosRecebidos = [];
    mod.escutarMudancaAuth((sessao, evento) => {
      eventosRecebidos.push({ sessao, evento });
    });
    listenerRegistrado('PASSWORD_RECOVERY', { user: { id: UUID_VALIDO } });
    listenerRegistrado('TOKEN_REFRESHED', { user: { id: UUID_VALIDO } });
    assert.deepEqual(
      eventosRecebidos.map((e) => e.evento),
      ['PASSWORD_RECOVERY', 'TOKEN_REFRESHED']
    );

    // Online com falha global -> fallback para scope: 'local'
    await mod.sairDaConta();
    assert.deepEqual(chamadasSignOut, [{ scope: 'global' }, { scope: 'local' }]);

    // Offline -> chama scope: 'local' diretamente
    chamadasSignOut.length = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false }
    });
    await mod.sairDaConta();
    assert.deepEqual(chamadasSignOut, [{ scope: 'local' }]);
  } finally {
    globalThis.window = windowAnterior;
    if (navigatorDescriptor) {
      Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    } else {
      delete globalThis.navigator;
    }
  }
});

test('uploadAvatarUsuario faz upload antes de remover extensões antigas e não bloqueia se a limpeza falhar', async () => {
  const operacoes = [];
  let falharUpload = false;
  let falharRemoveComExcecao = false;

  const windowAnterior = globalThis.window;
  const documentAnterior = globalThis.document;
  const createImageBitmapAnterior = globalThis.createImageBitmap;

  globalThis.createImageBitmap = async () => ({
    width: 100,
    height: 100,
    close() {}
  });

  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return { drawImage() {} };
        },
        toBlob(cb, mime) {
          cb({ size: 1024, type: mime });
        }
      };
    }
  };

  globalThis.window = {
    supabase: {
      createClient() {
        return {
          storage: {
            from(bucket) {
              assert.equal(bucket, 'avatars');
              return {
                async upload(caminho, _blob, opts) {
                  operacoes.push({ acao: 'upload', caminho, opts });
                  if (falharUpload) {
                    return { error: new Error('upload falhou') };
                  }
                  return { error: null };
                },
                async remove(caminhos) {
                  operacoes.push({ acao: 'remove', caminhos });
                  if (falharRemoveComExcecao) {
                    throw new Error('erro na limpeza');
                  }
                  return { error: null };
                }
              };
            }
          }
        };
      }
    }
  };

  try {
    const mod = await import(`../js/supabaseClient.js?avatar=${Date.now()}`);
    const arquivoWebp = { type: 'image/webp' };

    // Caso 1: sucesso -> upload ocorre ANTES do remove
    const caminho = await mod.uploadAvatarUsuario(UUID_VALIDO, arquivoWebp);
    assert.equal(caminho, `${UUID_VALIDO}/avatar.webp`);
    assert.deepEqual(
      operacoes.map((op) => op.acao),
      ['upload', 'remove']
    );
    assert.deepEqual(operacoes[1].caminhos, [
      `${UUID_VALIDO}/avatar.png`,
      `${UUID_VALIDO}/avatar.jpg`,
      `${UUID_VALIDO}/avatar.jpeg`
    ]);

    // Caso 2: falha no upload -> não remove extensões antigas
    operacoes.length = 0;
    falharUpload = true;
    await assert.rejects(() => mod.uploadAvatarUsuario(UUID_VALIDO, arquivoWebp), /upload falhou/);
    assert.deepEqual(
      operacoes.map((op) => op.acao),
      ['upload']
    );

    // Caso 3: erro na limpeza após upload bem-sucedido -> não bloqueia retorno
    operacoes.length = 0;
    falharUpload = false;
    falharRemoveComExcecao = true;
    const caminhoAposErroLimpeza = await mod.uploadAvatarUsuario(UUID_VALIDO, arquivoWebp);
    assert.equal(caminhoAposErroLimpeza, `${UUID_VALIDO}/avatar.webp`);
    assert.deepEqual(
      operacoes.map((op) => op.acao),
      ['upload', 'remove']
    );
  } finally {
    globalThis.window = windowAnterior;
    globalThis.document = documentAnterior;
    globalThis.createImageBitmap = createImageBitmapAnterior;
  }
});

test('traduzirErroSupabase traduz constraints da migration 006 (366 dias, tamanho e avatar_url)', () => {
  assert.match(
    traduzirErroSupabase({ message: 'new row violates check constraint "chk_escalas_dias_totais_limite"' }),
    /366 dias/
  );
  assert.match(
    traduzirErroSupabase({ message: 'new row violates check constraint "chk_escalas_observacao_tamanho"' }),
    /500 caracteres/
  );
  assert.match(
    traduzirErroSupabase({ message: 'new row violates check constraint "chk_perfis_avatar_url_formato"' }),
    /foto de perfil inválido/
  );
});

test('cadastrarComSenha envia options.data.nome_exibicao quando nome é informado', async () => {
  const chamadasSignUp = [];
  const windowAnterior = globalThis.window;

  globalThis.window = {
    localStorage: {},
    supabase: {
      createClient() {
        return {
          auth: {
            async signUp(payload) {
              chamadasSignUp.push(payload);
              return { data: { user: { id: UUID_VALIDO } }, error: null };
            }
          }
        };
      }
    }
  };

  try {
    const mod = await import(`../js/supabaseClient.js?signup=${Date.now()}`);
    await mod.cadastrarComSenha('novo@teste.com', '123456', '  João Silva  ');
    await mod.cadastrarComSenha('semnome@teste.com', '123456', '   ');

    assert.deepEqual(chamadasSignUp[0], {
      email: 'novo@teste.com',
      password: '123456',
      options: { data: { nome_exibicao: 'João Silva' } }
    });
    assert.deepEqual(chamadasSignUp[1], {
      email: 'semnome@teste.com',
      password: '123456'
    });
  } finally {
    globalThis.window = windowAnterior;
  }
});
