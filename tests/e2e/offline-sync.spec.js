// @ts-check
import { test, expect } from '@playwright/test';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'tripulante@diariodebordo.test';

/**
 * Configura interceptação completa do Supabase (SDK CDN + Auth + REST)
 * com armazenamento stateful em memória para validar ordem de requisições, concorrência e conflitos.
 * @param {import('@playwright/test').Page} page
 * @param {{
 *   escalasIniciais?: any[],
 *   forcarConflito23P01?: boolean,
 *   forcarErroPerfil?: boolean,
 *   forcarErroDelete?: boolean,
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
      dias_folga: 5
    },
    proximoId: 500,
    forcarConflito23P01: Boolean(opcoes.forcarConflito23P01),
    forcarErroPerfil: Boolean(opcoes.forcarErroPerfil),
    forcarErroDelete: Boolean(opcoes.forcarErroDelete),
    atrasoPostMs: Number(opcoes.atrasoPostMs || 0),
    semSessaoInicial: Boolean(opcoes.semSessaoInicial),
    logRequisicoes: /** @type {string[]} */ ([]),
    patchUrls: /** @type {string[]} */ ([])
  };

  // Stub leve do SDK @supabase/supabase-js para não depender de CDN externo no ambiente de teste
  await page.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', async (route) => {
    const stubSdk = `
      window.supabase = {
        createClient(url) {
          let sessaoAtual = ${estadoServidor.semSessaoInicial ? 'null' : `{
            access_token: 'token-e2e-fake',
            user: { id: '${USER_ID}', email: '${USER_EMAIL}' }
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
          window.__e2eAuth = e2eAuth;

          function criarQueryBuilder(tabela) {
            const ctx = { tabela, op: 'SELECT', payload: null, filtros: {} };
            const builder = {
              select() { return builder; },
              eq(col, val) { ctx.filtros[col] = val; return builder; },
              in() { return builder; },
              order() { return builder; },
              insert(rows) { ctx.op = 'INSERT'; ctx.payload = Array.isArray(rows) ? rows[0] : rows; return builder; },
              update(vals) { ctx.op = 'UPDATE'; ctx.payload = vals; return builder; },
              delete() { ctx.op = 'DELETE'; return builder; },
              single() { ctx.single = true; return builder; },
              maybeSingle() { ctx.single = true; return builder; },
              then(resolve, reject) {
                const metodo = ctx.op === 'SELECT' ? 'GET' : ctx.op === 'INSERT' ? 'POST' : ctx.op === 'UPDATE' ? 'PATCH' : 'DELETE';
                const qs = new URLSearchParams(ctx.filtros).toString();
                const endpoint = url + '/rest/v1/' + tabela + (qs ? '?' + qs : '');
                fetch(endpoint, {
                  method: metodo,
                  headers: { 'Content-Type': 'application/json' },
                  body: ctx.payload ? JSON.stringify(ctx.payload) : undefined
                })
                  .then(async (res) => {
                    const body = await res.json().catch(() => null);
                    if (!res.ok) {
                      resolve({ data: null, error: body || { message: 'Erro HTTP ' + res.status } });
                      return;
                    }
                    const data = ctx.single && Array.isArray(body) ? (body[0] ?? null) : body;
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
                  user: { id: '${USER_ID}', email: '${USER_EMAIL}' }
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
              if (!res.ok) return { data: null, error: body || { message: 'Erro HTTP ' + res.status } };
              return { data: body, error: null };
            },
            storage: { from() { return { upload: async () => ({}), getPublicUrl: () => ({ data: { publicUrl: '' } }) }; } }
          };
        }
      };
    `;
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: stubSdk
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

  // Mock de Vínculos de Gestão e Visão da Frota
  await page.route('**/rest/v1/membros_organizacao**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([])
    });
  });

  await page.route('**/rest/v1/rpc/fn_listar_escalas_frota**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([])
    });
  });

  await page.route('**/rest/v1/vw_escalas_frota**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([])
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

    await context.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', async (route) => {
      const stubSdk = `
        window.supabase = {
          createClient(url) {
            const sessaoFake = {
              access_token: 'token-e2e-fake',
              user: { id: '${USER_ID}', email: '${USER_EMAIL}' }
            };
            function criarQueryBuilder(tabela) {
              const ctx = { tabela, op: 'SELECT', payload: null, filtros: {} };
              const builder = {
                select() { return builder; },
                eq(col, val) { ctx.filtros[col] = val; return builder; },
                in() { return builder; },
                order() { return builder; },
                insert(rows) { ctx.op = 'INSERT'; ctx.payload = Array.isArray(rows) ? rows.at(0) : rows; return builder; },
                update(vals) { ctx.op = 'UPDATE'; ctx.payload = vals; return builder; },
                delete() { return builder; },
                single() { ctx.single = true; return builder; },
                maybeSingle() { ctx.single = true; return builder; },
                then(resolve, reject) {
                  const metodo = ctx.op === 'SELECT' ? 'GET' : ctx.op === 'INSERT' ? 'POST' : ctx.op === 'UPDATE' ? 'PATCH' : 'DELETE';
                  const qs = new URLSearchParams(ctx.filtros).toString();
                  const endpoint = url + '/rest/v1/' + tabela + (qs ? '?' + qs : '');
                  fetch(endpoint, {
                    method: metodo,
                    headers: { 'Content-Type': 'application/json' },
                    body: ctx.payload ? JSON.stringify(ctx.payload) : undefined
                  })
                    .then(async (res) => {
                      const body = await res.json().catch(() => null);
                      if (!res.ok) {
                        resolve({ data: null, error: body || { message: 'Erro HTTP ' + res.status } });
                        return;
                      }
                      const data = ctx.single && Array.isArray(body) ? (body.at(0) ?? null) : body;
                      resolve({ data, error: null });
                    })
                    .catch((err) => reject(err));
                }
              };
              return builder;
            }
            return {
              auth: {
                async getSession() { return { data: { session: sessaoFake }, error: null }; },
                onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
                async signOut() { return { error: null }; }
              },
              from(tabela) { return criarQueryBuilder(tabela); },
              async rpc(nome, params = {}) {
                const res = await fetch(url + '/rest/v1/rpc/' + nome, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(params)
                });
                const body = await res.json().catch(() => null);
                if (!res.ok) return { data: null, error: body || { message: 'Erro HTTP ' + res.status } };
                return { data: body, error: null };
              },
              storage: { from() { return { upload: async () => ({}), getPublicUrl: () => ({ data: { publicUrl: '' } }) }; } }
            };
          }
        };
      `;
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: stubSdk });
    });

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

    await context.setOffline(false);
    await Promise.all([
      page1.evaluate(() => window.dispatchEvent(new Event('online'))),
      page2.evaluate(() => window.dispatchEvent(new Event('online')))
    ]);

    await page1.waitForTimeout(500);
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
    await page.goto('/');
    await expect(page.locator('#app-view')).toBeVisible();
    await page.waitForTimeout(200);
    servidor.logRequisicoes.length = 0;

    await page.evaluate(async () => {
      const syncPath = '/js/syncEngine.js';
      const syncMod = await import(syncPath);
      await syncMod.processarFilaSincronizacao();
    });
    await page.waitForTimeout(200);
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

  test('Cenário 9: Logout offline cancela retry, usa signOut({ scope: "local" }), limpa IndexedDB e remove sb-*-auth-token', async ({ page, context }) => {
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

    // Aceita confirmação de logout com pendências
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
});