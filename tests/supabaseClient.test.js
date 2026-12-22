// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarCaminhoAvatar } from '../js/supabaseClient.js';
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
