// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_CONFIG } from '../js/config.js';

const RAIZ = path.resolve(import.meta.dirname, '..');

test('PWA: APP_CONFIG.cacheName está sincronizado com CACHE_NAME de service-worker.js', () => {
  const sw = fs.readFileSync(path.join(RAIZ, 'service-worker.js'), 'utf8');
  const matchCache = sw.match(/const\s+CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(matchCache, 'CACHE_NAME deve estar definido em service-worker.js');
  assert.equal(APP_CONFIG.cacheName, matchCache[1]);
});

test('PWA & SRI: @supabase/supabase-js está fixado com mesma versão exata em index.html e service-worker.js com integrity sha384 e crossorigin', () => {
  const html = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(RAIZ, 'service-worker.js'), 'utf8');

  const matchSwUrl = sw.match(/const\s+SUPABASE_SDK_URL\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(matchSwUrl, 'SUPABASE_SDK_URL deve estar definido em service-worker.js');
  const swUrl = matchSwUrl[1];
  assert.match(
    swUrl,
    /^https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@\d+\.\d+\.\d+\//,
    'SUPABASE_SDK_URL deve fixar versão exata (x.y.z)'
  );

  const matchScript = html.match(/<script\b[^>]*@supabase\/supabase-js[^>]*><\/script>/);
  assert.ok(matchScript, 'Tag <script> do Supabase deve existir em index.html');
  const tag = matchScript[0];

  assert.ok(tag.includes(`src="${swUrl}"`), 'src em index.html deve coincidir com SUPABASE_SDK_URL');
  assert.match(tag, /integrity="sha384-[A-Za-z0-9+/=]+"/, 'Script do Supabase deve ter integrity="sha384-..."');
  assert.ok(tag.includes('crossorigin="anonymous"'), 'Script do Supabase deve ter crossorigin="anonymous"');
});

test('CSP: style-src sem unsafe-inline, form-action self e zero style="..." em index.html e js/', () => {
  const html = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8');
  const matchCsp = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(matchCsp, 'Meta tag Content-Security-Policy deve existir em index.html');

  const csp = matchCsp[1];
  assert.match(csp, /style-src\s+'self';/, 'style-src deve restringir apenas a self');
  assert.ok(!csp.includes("'unsafe-inline'"), 'CSP não deve conter unsafe-inline');
  assert.match(csp, /form-action\s+'self';/, 'CSP deve incluir form-action self');

  assert.equal(/\sstyle\s*=\s*["']/.test(html), false, 'index.html não deve conter atributos style="..."');

  const jsDir = path.join(RAIZ, 'js');
  for (const arquivo of fs.readdirSync(jsDir)) {
    if (!arquivo.endsWith('.js')) continue;
    const conteudo = fs.readFileSync(path.join(jsDir, arquivo), 'utf8');
    assert.equal(
      /\sstyle\s*=\s*["']/.test(conteudo),
      false,
      `js/${arquivo} não deve gerar atributos style="..."`
    );
  }
});

test('PWA: todos os assets locais listados em ASSETS_ESTATICOS existem no repositório', () => {
  const sw = fs.readFileSync(path.join(RAIZ, 'service-worker.js'), 'utf8');
  const matchLista = sw.match(/const\s+ASSETS_ESTATICOS\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(matchLista, 'ASSETS_ESTATICOS deve estar definido em service-worker.js');

  const assetsLocais = [...matchLista[1].matchAll(/['"](\.\/[^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(assetsLocais.length > 0, 'ASSETS_ESTATICOS deve conter assets locais');

  for (const asset of assetsLocais) {
    if (asset === './') continue;
    const caminho = path.join(RAIZ, asset.slice(2));
    assert.ok(fs.existsSync(caminho), `Asset listado no Service Worker não existe: ${asset}`);
  }
});
