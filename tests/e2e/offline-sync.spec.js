// @ts-check
import { test, expect } from '@playwright/test';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_EMAIL = 'tripulante@diariodebordo.test';

/**
 * Configura interceptação completa do Supabase (SDK CDN + Auth + REST)
 * com armazenamento stateful em memória para validar ordem de requisições e conflitos 23P01.
 * @param {import('@playwright/test').Page} page
 * @param {{ escalasIniciais?: any[], forcarConflito23P01?: boolean }} [opcoes]
 */
async function mockarBackendSupabase(page, opcoes = {}) {
  const estadoServidor = {
    escalas: [...(opcoes.escalasIniciais || [])],
    proximoId: 500,
    forcarConflito23P01: Boolean(opcoes.forcarConflito23P01),
    logRequisicoes: /** @type {string[]} */ ([])
  };

  // Stub leve do SDK @supabase/supabase-js para não depender de CDN externo no ambiente de teste
  await page.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', async (route) => {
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
              async getSession() { return { data: { session: sessaoFake }, error: null }; },
              onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
              async signInWithPassword() { return { data: { session: sessaoFake, user: sessaoFake.user }, error: null }; },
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
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: stubSdk
    });
  });

  // Mock de Perfis
  await page.route('**/rest/v1/perfis**', async (route) => {
    const req = route.request();
    estadoServidor.logRequisicoes.push(`${req.method()} /perfis`);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: USER_ID,
          user_id: USER_ID,
          nome_exibicao: 'Comandante Teste',
          posto: 'CFL',
          embarcacao: 'Empurrador Solimões',
          empresa: 'Atem',
          dias_trabalho: 10,
          dias_folga: 5
        }
      ])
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