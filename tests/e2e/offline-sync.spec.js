// @ts-check
import { test, expect } from '@playwright/test';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'tripulante@diariodebordo.test';
const OUTRO_USER_ID = '22222222-2222-4222-8222-222222222222';
const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUPABASE_SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.min.js';

/**
 * Gera o código JS do stub completo do SDK @supabase/supabase-js para testes E2E,
 * incluindo .gte(), .limit(), storage.createSignedUrl() e storage.remove().
 * @param {{ semSessaoInicial?: boolean, userId?: string, userEmail?: string }} [opcoes]
 * @returns {string}
 */
function gerarStubSdkSupabase({
  semSessaoInicial = false,
  userId = USER_ID,
  userEmail = USER_EMAIL
} = {}) {
  return `
    window.supabase = {
      createClient(url) {
        let sessaoAtual = ${semSessaoInicial ? 'null' : `{
          access_token: 'token-e2e-fake',
          user: { id: '${userId}', email: '${userEmail}' }
        }`};
        const authListeners = [];
        const e2eAuth = {
          getSessionCalls: 0,
          signOutCalls: [],
          resetCalls: [],
          setSession(s) { sessaoAtual = s; },
          emit(event, session) {
            if (session !== undefined) sessaoAtual = session;
            for (const fn of authListeners) fn(event, sessaoAtual);
          }
        };
        const e2eStorage = window.__e2eStorage || {
          uploadCalls: [],
          signedUrlCalls: [],
          removeCalls: []
        };
        const e2eQueryLog = window.__e2eQueryLog || [];
        window.__e2eAuth = e2eAuth;
        window.__e2eStorage = e2eStorage;
        window.__e2eQueryLog = e2eQueryLog;

        function criarQueryBuilder(tabela) {
          const ctx = {
            tabela,
            op: 'SELECT',
            payload: null,
            filtros: {},
            gteFiltros: {},
            limite: null,
            single: false
          };
          const builder = {
            select() { return builder; },
            eq(col, val) { ctx.filtros[col] = String(val); return builder; },
            gte(col, val) { ctx.gteFiltros[col] = String(val); ctx.filtros[col + '__gte'] = String(val); return builder; },
            in(col, vals) {
              if (col && Array.isArray(vals)) {
                ctx.filtros[col + '__in'] = vals.join(',');
              }
              return builder;
            },
            order() { return builder; },
            limit(n) { ctx.limite = Number(n); ctx.filtros.limit = String(n); return builder; },
            insert(rows) { ctx.op = 'INSERT'; ctx.payload = Array.isArray(rows) ? rows[0] : rows; return builder; },
            update(vals) { ctx.op = 'UPDATE'; ctx.payload = vals; return builder; },
            delete() { ctx.op = 'DELETE'; return builder; },
            single() { ctx.single = true; return builder; },
            maybeSingle() { ctx.single = true; return builder; },
            then(resolve, reject) {
              const metodo = ctx.op === 'SELECT' ? 'GET' : ctx.op === 'INSERT' ? 'POST' : ctx.op === 'UPDATE' ? 'PATCH' : 'DELETE';
              const qs = new URLSearchParams(ctx.filtros).toString();
              const endpoint = url + '/rest/v1/' + tabela + (qs ? '?' + qs : '');
              e2eQueryLog.push({ tabela, metodo, filtros: { ...ctx.filtros }, gte: { ...ctx.gteFiltros }, limite: ctx.limite });
              fetch(endpoint, {
                method: metodo,
                headers: { 'Content-Type': 'application/json' },
                body: ctx.payload ? JSON.stringify(ctx.payload) : undefined
              })
                .then(async (res) => {
                  const body = await res.json().catch(() => null);
                  if (!res.ok) {
                    const errObj = body && typeof body === 'object'
                      ? { ...body, status: body.status || res.status }
                      : { status: res.status, message: 'Erro HTTP ' + res.status };
                    resolve({ data: null, error: errObj });
                    return;
                  }
                  let resultado = body;
                  if (Array.isArray(resultado) && ctx.limite !== null && Number.isFinite(ctx.limite)) {
                    resultado = resultado.slice(0, ctx.limite);
                  }
                  const data = ctx.single && Array.isArray(resultado) ? (resultado[0] ?? null) : resultado;
                  resolve({ data, error: null });
                })
                .catch((err) => reject(err));
            }
          };
          return builder;
        }

        return {
          auth: {
            async getSession() {
              e2eAuth.getSessionCalls++;
              return { data: { session: sessaoAtual }, error: null };
            },
            onAuthStateChange(cb) {
              authListeners.push(cb);
              return { data: { subscription: { unsubscribe() {} } } };
            },
            async signInWithPassword() {
              sessaoAtual = {
                access_token: 'token-e2e-fake',
                user: { id: '${userId}', email: '${userEmail}' }
              };
              return { data: { session: sessaoAtual, user: sessaoAtual.user }, error: null };
            },
            async resetPasswordForEmail(email, options) {
              e2eAuth.resetCalls.push({ email, options });
              return { data: {}, error: null };
            },
            async updateUser() {
              return { data: { user: sessaoAtual?.user || null }, error: null };
            },
            async signOut(options) {
              e2eAuth.signOutCalls.push(options || { scope: 'global' });
              sessaoAtual = null;
              return { error: null };
            }
          },
          from(tabela) { return criarQueryBuilder(tabela); },
          async rpc(nome, params = {}) {
            const res = await fetch(url + '/rest/v1/rpc/' + nome, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(params)
            });
            const body = await res.json().catch(() => null);
            if (!res.ok) {
              const errObj = body && typeof body === 'object'
                ? { ...body, status: body.status || res.status }
                : { status: res.status, message: 'Erro HTTP ' + res.status };
              return { data: null, error: errObj };
            }
            return { data: body, error: null };
          },
          storage: {
            from(bucket) {
              return {
                async upload(path, file, opts) {
                  e2eStorage.uploadCalls.push({ bucket, path, contentType: opts?.contentType || null });
                  return { data: { path }, error: null };
                },
                async createSignedUrl(path, expiresIn) {
                  e2eStorage.signedUrlCalls.push({ bucket, path, expiresIn });
                  return {
                    data: {
                      signedUrl: url + '/storage/v1/object/sign/' + bucket + '/' + path + '?token=e2e-signed'
                    },
                    error: null
                  };
                },
                async remove(paths) {
                  e2eStorage.removeCalls.push({ bucket, paths });
                  return { data: [], error: null };
                },
                getPublicUrl(path) {
                  return { data: { publicUrl: url + '/storage/v1/object/public/' + bucket + '/' + path } };
                }
              };
            }
          }
        };
      }
    };
  `;
}

/**
 * Instala o stub do SDK Supabase com CORS válido e ajusta o digest SRI na resposta HTML de teste
 * para que a verificação de integridade do Chromium permaneça ativa sem depender de CDN externo.
 * @param {import('@playwright/test').Page | import('@playwright/test').BrowserContext} alvo
 * @param {string} stubSdk
 */
async function instalarStubSdkComSri(alvo, stubSdk) {
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-384', new TextEncoder().encode(stubSdk));
  const bytes = new Uint8Array(hashBuf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const sriStub = `sha384-${btoa(bin)}`;

  await alvo.route((url) => url.origin === 'http://127.0.0.1:4173' && (url.pathname === '/' || url.pathname === '/index.html'), async (route) => {
    const resp = await route.fetch();
    const htmlOriginal = await resp.text();
    const htmlComSriStub = htmlOriginal.replace(
      /(<script[^>]*@supabase\/supabase-js[^>]*integrity=")sha384-[A-Za-z0-9+/=]+(")/,
      `$1${sriStub}$2`
    );
    await route.fulfill({
      response: resp,
      body: htmlComSriStub
    });
  });

  await alvo.route(SUPABASE_SDK_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      headers: {
        'access-control-allow-origin': '*'
      },
      body: stubSdk
    });
  });
}

/**
 * Configura interceptação completa do Supabase (SDK CDN + Auth + REST + RPC + Storage)
 * com armazenamento stateful em memória para validar ordem de requisições, concorrência e conflitos.
 * @param {import('@playwright/test').Page} page
 * @param {{
 *   escalasIniciais?: any[],
 *   perfilInicial?: Record<string, any>,
 *   vinculosGestao?: any[],
 *   escalasFrota?: any[],
 *   membrosEquipe?: any[],
 *   forcarConflito23P01?: boolean,
 *   forcarErroPerfil?: boolean,
 *   forcarErroDelete?: boolean,
 *   forcarErroAuth401?: boolean,
 *   atrasoPostMs?: number,
 *   semSessaoInicial?: boolean
 * }} [opcoes]
 */
async function mockarBackendSupabase(page, opcoes = {}) {
  const estadoServidor = {
    escalas: [...(opcoes.escalasIniciais || [])],
    perfil: {
      id: USER_ID,
      user_id: USER_ID,
      nome_exibicao: 'Comandante Teste',
      posto: 'CFL',
      embarcacao: 'Empurrador Solimões',
      empresa: 'Atem',
      dias_trabalho: 10,
      dias_folga: 5,
      ...(opcoes.perfilInicial || {})
    },
    vinculosGestao: [...(opcoes.vinculosGestao || [])],
    escalasFrota: [...(opcoes.escalasFrota || [])],
    membrosEquipe: [...(opcoes.membrosEquipe || [])],
    proximoId: 500,
    forcarConflito23P01: Boolean(opcoes.forcarConflito23P01),
    forcarErroPerfil: Boolean(opcoes.forcarErroPerfil),
    forcarErroDelete: Boolean(opcoes.forcarErroDelete),
    forcarErroAuth401: Boolean(opcoes.forcarErroAuth401),
    atrasoPostMs: Number(opcoes.atrasoPostMs || 0),
    semSessaoInicial: Boolean(opcoes.semSessaoInicial),
    logRequisicoes: /** @type {string[]} */ ([]),
    patchUrls: /** @type {string[]} */ ([]),
    papeisAtualizados: /** @type {{ id: string, papel: string }[]} */ ([])
  };

  const stubSdk = gerarStubSdkSupabase({
    semSessaoInicial: estadoServidor.semSessaoInicial
  });
  await instalarStubSdkComSri(page, stubSdk);

  // Mock de imagem assinada de avatar (evita 404/rede externa ao renderizar foto assinada)
  await page.route('**/storage/v1/object/sign/avatars/**', async (route) => {
    const rawPng = atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2cAAAAAASUVORK5CYII='
    );
    const png1x1 = Uint8Array.from(rawPng, (c) => c.charCodeAt(0));
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: /** @type {any} */ (png1x1)
    });
  });

  // Mock de Perfis
  await page.route('**/rest/v1/perfis**', async (route) => {
    const req = route.request();
    const method = req.method();
    estadoServidor.logRequisicoes.push(`${method} /perfis`);

    if (method === 'PATCH') {
      if (estadoServidor.forcarErroPerfil) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            code: '23514',
            message: 'new row for relation "perfis" violates check constraint "chk_perfis_posto_valido"'
          })
        });
        return;
      }
      const body = req.postDataJSON();
      estadoServidor.perfil = { ...estadoServidor.perfil, ...body };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([estadoServidor.perfil])
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([estadoServidor.perfil])
    });
  });

  // Mock de Vínculos de Gestão e Atualização de Papel
  await page.route('**/rest/v1/membros_organizacao**', async (route) => {
    const req = route.request();
    const method = req.method();
    estadoServidor.logRequisicoes.push(`${method} /membros_organizacao`);

    if (method === 'PATCH') {
      const urlObj = new URL(req.url());
      const membroId = urlObj.searchParams.get('id') || '';
      const body = req.postDataJSON() || {};
      estadoServidor.papeisAtualizados.push({ id: membroId, papel: body.papel });
      const idx = estadoServidor.membrosEquipe.findIndex((m) => String(m.membro_id) === membroId);
      if (idx >= 0 && body.papel) {
        estadoServidor.membrosEquipe[idx] = { ...estadoServidor.membrosEquipe[idx], papel: body.papel };
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: membroId, papel: body.papel }])
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(estadoServidor.vinculosGestao)
    });
  });

  await page.route('**/rest/v1/vw_equipe_organizacao**', async (route) => {
    estadoServidor.logRequisicoes.push('GET /vw_equipe_organizacao');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(estadoServidor.membrosEquipe)
    });
  });

  await page.route('**/rest/v1/rpc/fn_listar_escalas_frota**', async (route) => {
    estadoServidor.logRequisicoes.push('POST /rpc/fn_listar_escalas_frota');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(estadoServidor.escalasFrota)
    });
  });

  await page.route('**/rest/v1/vw_escalas_frota**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(estadoServidor.escalasFrota)
    });
  });

  // Mock de Escalas
  await page.route('**/rest/v1/escalas**', async (route) => {
    const req = route.request();
    const method = req.method();
    estadoServidor.logRequisicoes.push(`${method} /escalas`);

    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(estadoServidor.escalas)
      });
      return;
    }

    if (estadoServidor.forcarErroAuth401) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'PGRST301',
          message: 'JWT expired'
        })
      });
      return;
    }

    if (method === 'POST') {
      if (estadoServidor.atrasoPostMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, estadoServidor.atrasoPostMs));
      }

      if (estadoServidor.forcarConflito23P01) {
        estadoServidor.forcarConflito23P01 = false; // Falha na primeira tentativa, libera após correção
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            code: '23P01',
            message: 'conflicting key value violates exclusion constraint "excl_escalas_sem_sobreposicao_operacional"'
          })
        });
        return;
      }

      const body = req.postDataJSON();
      const criado = {
        ...body,
        id: estadoServidor.proximoId++,
        user_id: USER_ID
      };
      estadoServidor.escalas.push(criado);

      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify([criado])
      });
      return;
    }

    if (method === 'PATCH') {
      estadoServidor.patchUrls.push(req.url());
      const urlObj = new URL(req.url());
      const idParam = Number(urlObj.searchParams.get('id'));
      const body = req.postDataJSON();
      const idx = estadoServidor.escalas.findIndex((e) => e.id === idParam);
      if (idx >= 0) {
        estadoServidor.escalas[idx] = { ...estadoServidor.escalas[idx], ...body };
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([estadoServidor.escalas[idx]])
        });
      } else {
        await route.fulfill({ status: 404, body: '{}' });
      }
      return;
    }

    if (method === 'DELETE') {
      if (estadoServidor.forcarErroDelete) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            code: '42501',
            message: 'new row violates row-level security policy for table "escalas"'
          })
        });
        return;
      }

      const urlObj = new URL(req.url());
      const idParam = Number(urlObj.searchParams.get('id'));
      estadoServidor.escalas = estadoServidor.escalas.filter((e) => e.id !== idParam);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
  });

  return estadoServidor;
}

/**
 * Helper para ler o conteúdo atual da store `sync_queue` diretamente no navegador.
 * @param {import('@playwright/test').Page} page
 */
async function lerSyncQueueNoBrowser(page) {
  return page.evaluate(async () => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('diario_bordo_db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('sync_queue', 'readonly');
        const getAll = tx.objectStore('sync_queue').getAll();
        getAll.onsuccess = () => resolve(getAll.result || []);
        getAll.onerror = () => reject(getAll.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

test.describe('Ciclo Offline-First e Sincronização — Diário de Bordo', () => {
  test('Cenários 1, 2 e 3: Optimistic UI offline, coalescência na sync_queue e Push-then-Pull na reconexão', async ({ page, context }) => {
    const servidor = await mockarBackendSupabase(page);

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#perfil-nome-exibicao')).toHaveText('Comandante Teste');

    // 1. Desconecta a rede do dispositivo
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.locator('#offline-banner')).toBeVisible();
    await expect(page.locator('#offline-banner-texto')).not.toContainText('modo de leitura');
    await expect(page.locator('#offline-banner-texto')).toContainText('sincronizados automaticamente');

    // 2. Cenário 1: Lança um Embarque de 5 dias offline
    await page.locator('#btn-novo-registro').click();
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);

    await page.locator('#tipo-chips .tipo-chip[data-tipo="Embarque"]').click();
    await page.locator('#data_inicio').fill('2026-11-01');
    await page.locator('#data_fim').fill('2026-11-05');
    await page.locator('#observacao').fill('Comboio Solimões');
    await page.locator('#btn-salvar').click();

    // Optimistic UI imediata: aparece na tabela com badge "Pendente" e ID provisório temp_
    const linhaTabela = page.locator('#lista-escalas tr').first();
    await expect(linhaTabela).toContainText('Embarque');
    await expect(linhaTabela).toContainText('Pendente');
    await expect(linhaTabela).toContainText('5d');

    const btnEditar = linhaTabela.locator('button[data-action="editar"]');
    const tempId = await btnEditar.getAttribute('data-id');
    expect(tempId).toMatch(/^temp_/);

    // Métricas recalculadas na hora pelo motor (5 dias de trabalho na escala 10x5 -> 2 folgas geradas)
    await expect(page.locator('#total-trabalhado')).toHaveText('5d');
    await expect(page.locator('#folgas-geradas')).toHaveText('2d');

    // Valida IndexedDB: 1 item INSERT pendente na sync_queue
    let fila = await lerSyncQueueNoBrowser(page);
    expect(fila).toHaveLength(1);
    expect(fila[0].operacao).toBe('INSERT');
    expect(fila[0].status).toBe('pendente');

    // 3. Cenário 2: Edita o mesmo registro ainda offline (de 5 dias para 10 dias)
    await btnEditar.click();
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);
    await page.locator('#data_fim').fill('2026-11-10');
    await page.locator('#btn-salvar').click();

    // Métricas atualizam para 10d trabalhados e 5d de folga gerada
    await expect(page.locator('#total-trabalhado')).toHaveText('10d');
    await expect(page.locator('#folgas-geradas')).toHaveText('5d');

    // Coalescência atômica: sync_queue continua com APENAS 1 item (INSERT mesclado, sem UPDATE órfão)
    fila = await lerSyncQueueNoBrowser(page);
    expect(fila).toHaveLength(1);
    expect(fila[0].operacao).toBe('INSERT');
    expect(fila[0].payload.data_fim).toBe('2026-11-10');
    expect(fila[0].payload.dias_totais).toBe(10);

    // 4. Cenário 3: Reconecta e valida Push-then-Pull determinístico
    servidor.logRequisicoes.length = 0;
    const promessaSyncConcluido = page.evaluate(() => {
      return new Promise((resolve) => {
        window.addEventListener('sync:concluido', (ev) => resolve(/** @type {CustomEvent} */ (ev).detail), { once: true });
      });
    });

    const promessaGetPull = page.waitForResponse(
      (res) => res.url().includes('/rest/v1/escalas') && res.request().method() === 'GET'
    );

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    const detalheSync = await promessaSyncConcluido;
    expect(detalheSync.sincronizados).toBe(1);
    expect(detalheSync.errosNegocio).toBe(0);

    await promessaGetPull;

    // A fila no IndexedDB esvaziou completamente
    fila = await lerSyncQueueNoBrowser(page);
    expect(fila).toHaveLength(0);

    // A tabela substituiu temp_UUID pelo ID numérico 500 e removeu o badge "Pendente"
    await expect(linhaTabela.locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500');
    await expect(linhaTabela).not.toContainText('Pendente');

    // Ordem HTTP: POST /escalas (Push) ocorreu estritamente ANTES do GET /escalas (Pull)
    const idxPost = servidor.logRequisicoes.indexOf('POST /escalas');
    const idxGet = servidor.logRequisicoes.indexOf('GET /escalas');
    expect(idxPost).toBeGreaterThanOrEqual(0);
    expect(idxGet).toBeGreaterThan(idxPost);
  });

  test('Cenário 4: Recusa 23P01 do servidor exibe "Resolver conflito", alerta no modal e reenvia após ajuste', async ({ page }) => {
    await mockarBackendSupabase(page, { forcarConflito23P01: true });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    // Lança um registro que o servidor vai rejeitar com 23P01 na primeira sincronização
    await page.locator('#btn-novo-registro').click();
    await page.locator('#tipo-chips .tipo-chip[data-tipo="Porto"]').click();
    await page.locator('#data_inicio').fill('2026-11-12');
    await page.locator('#data_fim').fill('2026-11-14');
    await page.locator('#btn-salvar').click();

    // Aguarda a linha exibir a tag "Conflito" e o botão contextual "Resolver conflito"
    const linhaConflito = page.locator('#lista-escalas tr').first();
    await expect(linhaConflito).toContainText('Conflito');

    const btnResolver = linhaConflito.locator('button[data-action="editar"]');
    await expect(btnResolver).toHaveText('Resolver conflito');

    // Abre o modal de resolução de conflito
    await btnResolver.click();
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);
    await expect(page.locator('#aviso-conflito-modal')).toBeVisible();
    await expect(page.locator('#btn-salvar')).toHaveText('Salvar e reenviar');

    // Ajusta as datas e salva para reenviar
    await page.locator('#data_inicio').fill('2026-11-16');
    await page.locator('#data_fim').fill('2026-11-18');
    await page.locator('#btn-salvar').click();

    // Conflito limpo: tag "Conflito" desaparece, botão volta para "Editar" e ID real 500 é aplicado
    await expect(linhaConflito).not.toContainText('Conflito');
    await expect(linhaConflito.locator('button[data-action="editar"]')).toHaveText('Editar');
    await expect(linhaConflito.locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500');

    const filaFinal = await lerSyncQueueNoBrowser(page);
    expect(filaFinal).toHaveLength(0);
  });
});

test('Cenário 5: Multi-aba concorrente compartilha Web Lock e envia POST /escalas apenas 1 vez', async ({ browser }) => {
  const context = await browser.newContext();
  const estadoServidor = {
    escalas: /** @type {any[]} */ ([]),
    proximoId: 500,
    logRequisicoes: /** @type {string[]} */ ([])
  };

  const stubSdk = gerarStubSdkSupabase();
  await instalarStubSdkComSri(context, stubSdk);

  await context.route('**/rest/v1/perfis**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: USER_ID,
        user_id: USER_ID,
        nome_exibicao: 'Comandante Teste',
        posto: 'CFL',
        embarcacao: 'Empurrador Solimões',
        empresa: 'Atem',
        dias_trabalho: 10,
        dias_folga: 5
      }])
    });
  });

  await context.route('**/rest/v1/membros_organizacao**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  await context.route('**/rest/v1/rpc/fn_listar_escalas_frota**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  await context.route('**/rest/v1/vw_escalas_frota**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  await context.route('**/rest/v1/escalas**', async (route) => {
    const req = route.request();
    const method = req.method();
    estadoServidor.logRequisicoes.push(`${method} /escalas`);

    if (method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(estadoServidor.escalas) });
      return;
    }

    if (method === 'POST') {
      const body = req.postDataJSON();
      const criado = { ...body, id: estadoServidor.proximoId++, user_id: USER_ID };
      estadoServidor.escalas.push(criado);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([criado]) });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  const page1 = await context.newPage();
  const page2 = await context.newPage();

  await page1.goto('/');
  await page2.goto('/');
  await expect(page1.locator('#app-view')).toBeVisible();
  await expect(page2.locator('#app-view')).toBeVisible();

  await context.setOffline(true);

  await page1.locator('#btn-novo-registro').click();
  await page1.locator('#tipo-chips .tipo-chip[data-tipo="Embarque"]').click();
  await page1.locator('#data_inicio').fill('2026-11-20');
  await page1.locator('#data_fim').fill('2026-11-22');
  await page1.locator('#btn-salvar').click();
  await expect(page1.locator('#modal-registro')).not.toHaveClass(/is-open/);

  // Espera determinística: aguarda conclusão de sincronização em ambas as abas e reconciliação de ID 500
  const promessaSyncAba1 = page1.evaluate(() => new Promise((resolve) => {
    window.addEventListener('sync:concluido', (ev) => resolve(/** @type {CustomEvent} */ (ev).detail), { once: true });
  }));
  const promessaSyncAba2 = page2.evaluate(() => new Promise((resolve) => {
    window.addEventListener('sync:concluido', (ev) => resolve(/** @type {CustomEvent} */ (ev).detail), { once: true });
  }));

  await context.setOffline(false);
  await Promise.all([
    page1.evaluate(() => window.dispatchEvent(new Event('online'))),
    page2.evaluate(() => window.dispatchEvent(new Event('online')))
  ]);

  await Promise.all([promessaSyncAba1, promessaSyncAba2]);

  await expect(page1.locator('#lista-escalas tr').first().locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500');
  await expect(page2.locator('#lista-escalas tr').first().locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500');
  await expect.poll(async () => (await lerSyncQueueNoBrowser(page1)).length).toBe(0);

  const posts = estadoServidor.logRequisicoes.filter((r) => r === 'POST /escalas');
  expect(posts).toHaveLength(1);
  expect(estadoServidor.escalas).toHaveLength(1);

  await context.close();
});

test.describe('Integridade Offline-First, Concorrência e Sessão', () => {
  test('Cenário 6: Sem pendências não dispara sync:sessao_expirada, visibilitychange não faz pull redundante e resetarStatusProcessando respeita Web Lock', async ({ page }) => {
    // Parte A: Sem sessão e sem pendências -> não deve disparar sync:sessao_expirada
    await mockarBackendSupabase(page, { semSessaoInicial: true });
    await page.goto('/');
    await expect(page.locator('#auth-view')).toBeVisible();

    const resultadoSemSessao = await page.evaluate(async () => {
      let disparouExpirada = false;
      window.addEventListener('sync:sessao_expirada', () => { disparouExpirada = true; });
      const chamadasAntes = /** @type {any} */ (window).__e2eAuth.getSessionCalls;
      const syncPath = '/js/syncEngine.js';
      const syncMod = await import(syncPath);
      await syncMod.processarFilaSincronizacao();
      return {
        disparouExpirada,
        chamadasDelta: /** @type {any} */ (window).__e2eAuth.getSessionCalls - chamadasAntes
      };
    });

    expect(resultadoSemSessao.disparouExpirada).toBe(false);
    expect(resultadoSemSessao.chamadasDelta).toBe(0);

    // Parte B: Logado sem pendências -> sync:concluido sem sincronizados e sem pullExplicito não dispara GET /escalas
    const servidor = await mockarBackendSupabase(page);
    await page.addInitScript(() => {
      /** @type {any} */ (window).__bootSyncDone = new Promise((resolve) => {
        window.addEventListener('sync:concluido', () => resolve(true), { once: true });
      });
    });
    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();
    await page.evaluate(() => /** @type {any} */ (window).__bootSyncDone);
    await expect(page.locator('#sem-registros')).toBeVisible();
    servidor.logRequisicoes.length = 0;

    await page.evaluate(async () => {
      const syncPath = '/js/syncEngine.js';
      const syncMod = await import(syncPath);
      await syncMod.processarFilaSincronizacao();
    });
    expect(servidor.logRequisicoes.filter((r) => r === 'GET /escalas')).toHaveLength(0);

    // Parte C: recuperarItensProcessandoComLock não reseta item quando diario_bordo_sync_lock está ocupado, e reseta quando livre
    const resultadoLock = await page.evaluate(async (uid) => {
      const idbPath = '/js/indexedDB.js';
      const syncPath = '/js/syncEngine.js';
      const idb = await import(idbPath);
      const syncMod = await import(syncPath);
      const qId = await idb.enfileirarMutacao('escalas', 'INSERT', {
        id: 'temp_lock_test',
        userId: uid,
        tipo: 'Porto',
        data_inicio: '2026-12-01',
        data_fim: '2026-12-01',
        dias_totais: 1
      });
      await idb.marcarStatusFila(Number(qId), 'processando');

      let resetadosComLockOcupado = -1;
      await navigator.locks.request('diario_bordo_sync_lock', async () => {
        resetadosComLockOcupado = await syncMod.recuperarItensProcessandoComLock();
      });

      const filaAposOcupado = await idb.obterTodasMutacoesFila();
      const statusAposOcupado = filaAposOcupado.find((i) => i.id === qId)?.status;

      const resetadosComLockLivre = await syncMod.recuperarItensProcessandoComLock();
      const filaAposLivre = await idb.obterTodasMutacoesFila();
      const statusAposLivre = filaAposLivre.find((i) => i.id === qId)?.status;

      await idb.removerDaFila(Number(qId));
      return { resetadosComLockOcupado, statusAposOcupado, resetadosComLockLivre, statusAposLivre };
    }, USER_ID);

    expect(resultadoLock.resetadosComLockOcupado).toBe(0);
    expect(resultadoLock.statusAposOcupado).toBe('processando');
    expect(resultadoLock.resetadosComLockLivre).toBe(1);
    expect(resultadoLock.statusAposLivre).toBe('pendente');
  });

  test('Cenário 7: Edição em voo não é sobrescrita por snapshot antigo, não envia PATCH temp_* e drena via syncRequisitadoNovamente', async ({ page }) => {
    const servidor = await mockarBackendSupabase(page, { atrasoPostMs: 350 });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    // 1. Cria novo lançamento online (POST /escalas fica em voo por 350ms)
    await page.locator('#btn-novo-registro').click();
    await page.locator('#tipo-chips .tipo-chip[data-tipo="Embarque"]').click();
    await page.locator('#data_inicio').fill('2026-10-01');
    await page.locator('#data_fim').fill('2026-10-03');
    await page.locator('#observacao').fill('Versao 1');
    await page.locator('#btn-salvar').click();

    // 2. Enquanto o INSERT está em voo (processando), edita o MESMO registro temp_* para Versao 2
    const linha = page.locator('#lista-escalas tr').first();
    await expect(linha).toContainText('Versao 1');
    await linha.locator('button[data-action="editar"]').click();
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);
    await page.locator('#data_fim').fill('2026-10-06');
    await page.locator('#observacao').fill('Versao 2 Em Voo');
    await page.locator('#btn-salvar').click();

    // 3. Aguarda ambos (POST -> PATCH com ID real 500) finalizarem e convergirem em Versao 2
    await expect(linha).toContainText('Versao 2 Em Voo', { timeout: 5000 });
    await expect(linha).toContainText('6d', { timeout: 5000 });
    await expect(linha.locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500', { timeout: 5000 });
    await expect(linha).not.toContainText('Pendente', { timeout: 5000 });

    const filaFinal = await lerSyncQueueNoBrowser(page);
    expect(filaFinal).toHaveLength(0);

    // Nenhum PATCH foi disparado com temp_*
    expect(servidor.patchUrls.length).toBeGreaterThanOrEqual(1);
    for (const urlPatch of servidor.patchUrls) {
      expect(urlPatch).not.toContain('temp_');
      expect(urlPatch).toContain('id=500');
    }
    expect(servidor.escalas).toHaveLength(1);
    expect(servidor.escalas[0].observacao).toBe('Versao 2 Em Voo');
    expect(servidor.escalas[0].dias_totais).toBe(6);
  });

  test('Cenário 8: abrirBanco compartilha Promise concorrente e limparDadosUsuarioLocal filtra apenas escalas na sync_queue', async ({ page }) => {
    await mockarBackendSupabase(page);
    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    const resultado = await page.evaluate(async (uid) => {
      const idbPath = '/js/indexedDB.js';
      const idb = await import(idbPath);
      const [db1, db2] = await Promise.all([idb.abrirBanco(), idb.abrirBanco()]);

      await idb.enfileirarMutacao('escalas', 'INSERT', {
        id: 'temp_limpar_1',
        userId: uid,
        tipo: 'Porto',
        data_inicio: '2026-09-01',
        data_fim: '2026-09-02',
        dias_totais: 2
      });
      await idb.enfileirarMutacao('perfis', 'UPDATE', {
        userId: uid,
        dados: { nome_exibicao: 'Perfil Preservado' }
      });

      await idb.limparDadosUsuarioLocal(uid);
      const filaRestante = await idb.obterTodasMutacoesFila();
      await idb.removerMutacoesPorAlvo('perfis', uid);

      return {
        mesmaConexao: db1 === db2,
        tabelasRestantes: filaRestante.map((i) => i.tabela)
      };
    }, USER_ID);

    expect(resultado.mesmaConexao).toBe(true);
    expect(resultado.tabelasRestantes).toEqual(['perfis']);
  });

  test('Cenário 9: Logout offline cancelável preserva fila e confirmação limpa IndexedDB, usa signOut local e remove sb-*-auth-token', async ({ page, context }) => {
    await mockarBackendSupabase(page);
    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    await page.evaluate(() => {
      window.localStorage.setItem('sb-testproject-auth-token', '{"access_token":"secret"}');
      window.localStorage.setItem('sb-testproject-auth-token-code-verifier', 'cv-123');
    });

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    // Cria mutação offline pendente
    await page.locator('#btn-novo-registro').click();
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);
    await page.locator('#data_inicio').fill('2026-08-10');
    await page.locator('#data_fim').fill('2026-08-12');
    await page.locator('#btn-salvar').click();
    await expect(page.locator('#modal-registro')).not.toHaveClass(/is-open/);
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(1);

    // 1. Cancelar o diálogo preserva sessão e fila local
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('#btn-sair').click();
    await expect(page.locator('#app-view')).toBeVisible();
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(1);

    // 2. Aceitar confirmação de logout com pendências limpa tudo com segurança
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#btn-sair').click();

    await expect(page.locator('#auth-view')).toBeVisible();

    const filaPosLogout = await lerSyncQueueNoBrowser(page);
    const estadoPosLogout = await page.evaluate(() => {
      const tokensRestantes = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('sb-')) tokensRestantes.push(k);
      }
      return {
        tokensRestantes,
        signOutCalls: /** @type {any} */ (window).__e2eAuth.signOutCalls
      };
    });

    expect(estadoPosLogout.tokensRestantes).toHaveLength(0);
    expect(filaPosLogout).toHaveLength(0);
    expect(estadoPosLogout.signOutCalls.some((c) => c?.scope === 'local')).toBe(true);
  });

  test('Cenário 10: Reset de senha envia redirectTo, PASSWORD_RECOVERY abre formulário de conta e TOKEN_REFRESHED retoma sync', async ({ page }) => {
    const servidor = await mockarBackendSupabase(page, { semSessaoInicial: true });
    await page.goto('/');
    await expect(page.locator('#auth-view')).toBeVisible();

    // 1. Esqueci minha senha envia redirectTo
    await page.locator('#auth-email').fill(USER_EMAIL);
    await page.locator('#link-esqueci-senha').click();
    await expect(page.locator('#auth-msg')).toContainText('Link de redefinição enviado');

    const resetCalls = await page.evaluate(() => /** @type {any} */ (window).__e2eAuth.resetCalls);
    expect(resetCalls).toHaveLength(1);
    expect(resetCalls[0].options?.redirectTo).toContain('http://127.0.0.1:4173');

    // 2. PASSWORD_RECOVERY abre app autenticado com formulário de conta aberto
    await page.evaluate(({ uid, email }) => {
      /** @type {any} */ (window).__e2eAuth.emit('PASSWORD_RECOVERY', {
        access_token: 'recovery-token',
        user: { id: uid, email }
      });
    }, { uid: USER_ID, email: USER_EMAIL });

    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#conta-form')).toBeVisible();
    await expect(page.locator('#conta-msg')).toContainText('Defina sua nova senha');

    // 3. TOKEN_REFRESHED retoma fila que estava aguardando sessão válida
    await page.evaluate(async (uid) => {
      const idbPath = '/js/indexedDB.js';
      const idb = await import(idbPath);
      await idb.enfileirarMutacao('escalas', 'INSERT', {
        id: 'temp_after_refresh',
        userId: uid,
        tipo: 'Porto',
        data_inicio: '2026-07-01',
        data_fim: '2026-07-02',
        dias_totais: 2,
        observacao: 'Apos Refresh'
      });
      /** @type {any} */ (window).__e2eAuth.emit('TOKEN_REFRESHED', {
        access_token: 'fresh-token',
        user: { id: uid, email: 'tripulante@diariodebordo.test' }
      });
    }, USER_ID);

    await expect(page.locator('#lista-escalas')).toContainText('Apos Refresh', { timeout: 5000 });
    expect(servidor.escalas.some((e) => e.observacao === 'Apos Refresh')).toBe(true);
  });

  test('Cenário 11: Erro de negócio em perfis e em DELETE expõe recuperação e descarte restaurando estado do servidor', async ({ page }) => {
    await mockarBackendSupabase(page, {
      forcarErroPerfil: true,
      forcarErroDelete: true,
      escalasIniciais: [
        {
          id: 700,
          user_id: USER_ID,
          tipo: 'Embarque',
          data_inicio: '2026-06-01',
          data_fim: '2026-06-05',
          dias_totais: 5,
          observacao: 'Escala Protegida'
        }
      ]
    });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#lista-escalas')).toContainText('Escala Protegida');

    const fecharToasts = async () => {
      const botoesFechar = page.locator('#toast-container .toast-close');
      while ((await botoesFechar.count()) > 0) {
        await botoesFechar.first().click();
      }
    };

    // 1. Erro de negócio em perfis -> exibe banner com editar e descartar
    await page.locator('#btn-toggle-perfil').click();
    await page.locator('#input-nome').fill('Nome Rejeitado');
    await page.locator('#btn-salvar-perfil').click();

    await expect(page.locator('#conflito-sync-banner')).toBeVisible();
    await expect(page.locator('#conflito-sync-titulo')).toContainText('Erro ao sincronizar perfil');
    await expect(page.locator('#btn-resolver-conflito-topo')).toHaveText('Editar perfil e reenviar');
    await expect(page.locator('#btn-descartar-conflito-topo')).toHaveText('Descartar alteração do perfil');

    // Descartar alteração do perfil restaura nome do servidor e limpa fila
    await fecharToasts();
    await page.locator('#btn-descartar-conflito-topo').click();
    await expect(page.locator('#conflito-sync-banner')).toBeHidden();
    await expect(page.locator('#perfil-nome-exibicao')).toHaveText('Comandante Teste');
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(0);

    // 2. Erro de negócio em DELETE -> exibe banner com tentar novamente e descartar exclusão
    await fecharToasts();
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#lista-escalas button[data-action="excluir"]').first().click();

    await expect(page.locator('#conflito-sync-banner')).toBeVisible();
    await expect(page.locator('#conflito-sync-titulo')).toContainText('Erro ao excluir lançamento no servidor');
    await expect(page.locator('#btn-resolver-conflito-topo')).toHaveText('Tentar excluir novamente');
    await expect(page.locator('#btn-descartar-conflito-topo')).toHaveText('Descartar exclusão e restaurar');

    // Descartar exclusão remove item da fila e restaura escala do servidor na tabela
    await fecharToasts();
    await page.locator('#btn-descartar-conflito-topo').click();
    await expect(page.locator('#conflito-sync-banner')).toBeHidden();
    await expect(page.locator('#lista-escalas')).toContainText('Escala Protegida');
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(0);
  });

  test('Cenário 12: Sessão expirada (401/JWT expired) protege fila offline sem perda de dados e sincroniza após renovação', async ({ page, context }) => {
    const servidor = await mockarBackendSupabase(page, { forcarErroAuth401: true });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    // 1. Lança registro offline
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    await page.locator('#btn-novo-registro').click();
    await page.locator('#tipo-chips .tipo-chip[data-tipo="Embarque"]').click();
    await page.locator('#data_inicio').fill('2026-05-10');
    await page.locator('#data_fim').fill('2026-05-14');
    await page.locator('#observacao').fill('Preservado Sessao Expirada');
    await page.locator('#btn-salvar').click();

    await expect(page.locator('#lista-escalas tr').first()).toContainText('Preservado Sessao Expirada');
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(1);

    // 2. Reconecta enquanto o servidor rejeita com 401/PGRST301 (JWT expired)
    const promessaSessaoExpirada = page.evaluate(() => new Promise((resolve) => {
      window.addEventListener('sync:sessao_expirada', () => resolve(true), { once: true });
    }));

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await promessaSessaoExpirada;

    // Toast de sessão expirada exibido e item permanece salvo e pendente na fila (não descartado nem erro_negocio)
    await expect(page.locator('#toast-container')).toContainText('Sessão expirada');
    await expect(page.locator('#toast-container')).toContainText('continuam salvos com segurança');
    const filaExpirada = await lerSyncQueueNoBrowser(page);
    expect(filaExpirada).toHaveLength(1);
    expect(filaExpirada[0].status).toBe('pendente');

    // 3. Sessão renovada (TOKEN_REFRESHED) libera o servidor e drena o lançamento preservado
    servidor.forcarErroAuth401 = false;
    await page.evaluate(({ uid, email }) => {
      /** @type {any} */ (window).__e2eAuth.emit('TOKEN_REFRESHED', {
        access_token: 'token-renovado-e2e',
        user: { id: uid, email }
      });
    }, { uid: USER_ID, email: USER_EMAIL });

    const linha = page.locator('#lista-escalas tr').first();
    await expect(linha.locator('button[data-action="editar"]')).toHaveAttribute('data-id', '500');
    await expect(linha).not.toContainText('Pendente');
    expect(await lerSyncQueueNoBrowser(page)).toHaveLength(0);
  });
});

test.describe('Painel da Frota, Gestão Admin, CSP e Acessibilidade', () => {
  test('Cenário 13: Painel da Frota (Radar, filtros e sigilo LGPD) e Painel Admin (proteção auto-rebaixamento, busca e atualização de papel)', async ({ page }) => {
    const hoje = new Date();
    const formatIso = (deltaDias) => {
      const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + deltaDias);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const servidor = await mockarBackendSupabase(page, {
      vinculosGestao: [
        {
          id: 'mem-admin-1',
          organizacao_id: ORG_ID,
          papel: 'admin_org',
          embarcacao: 'Empurrador Solimões',
          organizacoes: { nome: 'Navegação Amazônia' }
        }
      ],
      escalasFrota: [
        {
          user_id: OUTRO_USER_ID,
          nome_exibicao: 'Marinheiro Silva',
          posto: 'MFC',
          embarcacao: 'Empurrador Solimões',
          tipo: 'Embarque',
          data_inicio: formatIso(-5),
          data_fim: formatIso(3),
          dias_totais: 9,
          observacao: 'Trecho Manaus-Santarém'
        },
        {
          user_id: '33333333-3333-4333-8333-333333333333',
          nome_exibicao: 'Piloto Costa',
          posto: 'PLF',
          embarcacao: 'Balsa Rio Negro',
          tipo: 'Folga',
          data_inicio: formatIso(-3),
          data_fim: formatIso(1),
          dias_totais: 5,
          observacao: 'Folga em terra'
        },
        {
          user_id: '44444444-4444-4444-8444-444444444444',
          nome_exibicao: 'Taifeiro Souza',
          posto: 'TAA',
          embarcacao: 'Balsa Rio Negro',
          tipo: 'Atestado',
          data_inicio: formatIso(-1),
          data_fim: formatIso(2),
          dias_totais: 4,
          observacao: 'CID confidencial nunca deve aparecer'
        }
      ],
      membrosEquipe: [
        {
          membro_id: 'mem-admin-1',
          organizacao_id: ORG_ID,
          user_id: USER_ID,
          papel: 'admin_org',
          embarcacao: 'Empurrador Solimões',
          nome_exibicao: 'Comandante Teste',
          posto: 'CFL',
          empresa: 'Atem'
        },
        {
          membro_id: 'mem-trip-2',
          organizacao_id: ORG_ID,
          user_id: OUTRO_USER_ID,
          papel: 'tripulante',
          embarcacao: 'Empurrador Solimões',
          nome_exibicao: 'Marinheiro Silva',
          posto: 'MFC',
          empresa: 'Atem'
        }
      ]
    });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    // 1. Visão da Frota visível com Radar de Rendições e sigilo LGPD
    await expect(page.locator('#secao-frota')).toBeVisible();
    await expect(page.locator('#radar-rendicoes-frota .radar-card-urgente .radar-contador')).toHaveText('1');
    await expect(page.locator('#radar-rendicoes-frota .radar-card-terra .radar-contador')).toHaveText('1');
    await expect(page.locator('#lista-escalas-frota')).toContainText('Sigilo médico (LGPD)');
    await expect(page.locator('#lista-escalas-frota')).not.toContainText('CID confidencial');

    // 2. Filtros da frota (embarcação + tipo)
    await page.locator('#filtro-frota-embarcacao').selectOption('Empurrador Solimões');
    await expect(page.locator('#lista-escalas-frota tr')).toHaveCount(1);
    await expect(page.locator('#lista-escalas-frota')).toContainText('Marinheiro Silva');

    await page.locator('#filtro-frota-embarcacao').selectOption('');
    await page.locator('#filtro-frota-tipo').selectOption('Atestado');
    await expect(page.locator('#lista-escalas-frota tr')).toHaveCount(1);
    await expect(page.locator('#lista-escalas-frota')).toContainText('Taifeiro Souza');

    // 3. Painel Admin visível com proteção contra auto-rebaixamento
    await expect(page.locator('#secao-equipe')).toBeVisible();
    const linhaPropria = page.locator('#tbody-equipe tr.admin-row-current-user');
    await expect(linhaPropria).toHaveCount(1);
    await expect(linhaPropria.locator('select.select-papel-membro')).toBeDisabled();
    await expect(linhaPropria.locator('button.btn-acao-protegida')).toBeDisabled();
    await expect(linhaPropria.locator('button.btn-acao-protegida')).toHaveText('Protegido');

    // 4. Busca instantânea e promoção de papel de outro membro
    await page.locator('#filtro-equipe-busca').fill('Silva');
    await expect(page.locator('#tbody-equipe tr')).toHaveCount(1);

    const linhaSilva = page.locator('#tbody-equipe tr[data-membro-id="mem-trip-2"]');
    await linhaSilva.locator('select.select-papel-membro').selectOption('comandante');
    await linhaSilva.locator('button.btn-salvar-papel').click();

    await expect(page.locator('#toast-container')).toContainText('Permissão atualizada');
    expect(servidor.papeisAtualizados).toEqual([{ id: 'mem-trip-2', papel: 'comandante' }]);
  });

  test('Cenário 14: CSP sem violações, empty-state, focus trap + inert + restauração no modal, teclado no calendário e stub completo (.gte/.limit/storage)', async ({ page }) => {
    await page.addInitScript(() => {
      /** @type {any} */ (window).__cspViolations = [];
      window.addEventListener('securitypolicyviolation', (ev) => {
        /** @type {any} */ (window).__cspViolations.push({
          violatedDirective: ev.violatedDirective,
          blockedURI: ev.blockedURI
        });
      });
    });

    await mockarBackendSupabase(page, {
      perfilInicial: {
        avatar_url: `${USER_ID}/avatar.jpg`
      }
    });

    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();

    // 1. Empty-state no histórico quando não há lançamentos
    await expect(page.locator('#sem-registros')).toBeVisible();
    await expect(page.locator('#sem-registros')).toContainText('Nenhum registro lançado ainda');

    // 2. Storage createSignedUrl resolveu avatar assinado sem erro e stub suporta .gte/.limit/remove
    await expect(page.locator('#avatar-box img')).toBeVisible();
    const capacidadesStub = await page.evaluate(async () => {
      const sbPath = '/js/supabaseClient.js';
      const { obterClienteSupabase } = await import(sbPath);
      const sb = obterClienteSupabase();
      const resQuery = await sb.from('escalas').select('*').gte('data_inicio', '2026-01-01').limit(5);
      const resRemove = await sb.storage.from('avatars').remove(['11111111-1111-4111-8111-111111111111/avatar.png']);
      const queryComGteELimit = /** @type {any[]} */ (/** @type {any} */ (window).__e2eQueryLog).find(
        (q) => q.tabela === 'escalas' && q.limite === 5
      );
      return {
        signedCalls: /** @type {any} */ (window).__e2eStorage.signedUrlCalls.length,
        removeCalls: /** @type {any} */ (window).__e2eStorage.removeCalls.length,
        queryErro: resQuery.error,
        removeErro: resRemove.error,
        ultimaQuery: queryComGteELimit
      };
    });
    expect(capacidadesStub.signedCalls).toBeGreaterThanOrEqual(1);
    expect(capacidadesStub.removeCalls).toBe(1);
    expect(capacidadesStub.queryErro).toBeNull();
    expect(capacidadesStub.removeErro).toBeNull();
    expect(capacidadesStub.ultimaQuery?.gte).toEqual({ data_inicio: '2026-01-01' });
    expect(capacidadesStub.ultimaQuery?.limite).toBe(5);

    // 3. Acesso por teclado nos dias do calendário (ArrowRight + Enter abre o modal)
    const primeiroDiaBtn = page.locator('#cal-grid .cal-day-trigger').first();
    await primeiroDiaBtn.focus();
    await page.keyboard.press('ArrowRight');
    const segundoDiaBtn = page.locator('#cal-grid .cal-day-trigger').nth(1);
    await expect(segundoDiaBtn).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page.locator('#modal-registro')).toHaveClass(/is-open/);

    // 4. Fundo fica inert enquanto o modal está aberto
    const appInertAberto = await page.evaluate(() => Boolean(document.getElementById('app-view')?.inert));
    expect(appInertAberto).toBe(true);

    // 5. Focus trap mantém o foco dentro de #modal-registro com Tab e Shift+Tab
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const dentroModal = await page.evaluate(() =>
        Boolean(document.getElementById('modal-registro')?.contains(document.activeElement))
      );
      expect(dentroModal).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    const dentroModalShift = await page.evaluate(() =>
      Boolean(document.getElementById('modal-registro')?.contains(document.activeElement))
    );
    expect(dentroModalShift).toBe(true);

    // 6. Escape fecha modal, remove inert e restaura foco ao botão do dia que abriu o modal
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal-registro')).not.toHaveClass(/is-open/);
    const appInertFechado = await page.evaluate(() => Boolean(document.getElementById('app-view')?.inert));
    expect(appInertFechado).toBe(false);
    await expect(segundoDiaBtn).toBeFocused();

    // 7. Zero violações de CSP em todo o fluxo
    const violacoesCsp = await page.evaluate(() => /** @type {any} */ (window).__cspViolations);
    expect(violacoesCsp).toEqual([]);
  });
});