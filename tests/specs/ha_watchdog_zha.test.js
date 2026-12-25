'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeRuntime } = require('../runtime/fake_shelly_runtime');
const { loadHaWatchdog } = require('../runtime/load_ha_watchdog');

function loadZhaWatchdog(runtime, config = {}) {
  return loadHaWatchdog(runtime, {
    ...config,
    zigbee_integration: 'zha',
  });
}

function getCalls(runtime, method) {
  return runtime.shellyCalls.filter((call) => call.method === method);
}

function countSetConfigMode(runtime, mode) {
  return getCalls(runtime, 'Switch.SetConfig').filter(
    (call) => call.params.config?.in_mode === mode
  ).length;
}

test('ZHA-01: verifica o endpoint autenticado base da API do Home Assistant', () => {
  const runtime = createFakeRuntime();
  loadZhaWatchdog(runtime);

  const request = getCalls(runtime, 'HTTP.Request')[0];

  assert.equal(request.params.url, 'http://ha.local:8123/api/');
  assert.equal(request.params.headers.Authorization, 'Bearer test-token');
});

test('ZHA aceita HTTPS com a CA privada configurada no Shelly', () => {
  const runtime = createFakeRuntime({ inMode: 'flip' });
  loadZhaWatchdog(runtime, { ha_scheme: 'https', ha_tls_ca: 'user_ca.pem' });

  const request = getCalls(runtime, 'HTTP.Request')[0];
  assert.equal(request.params.url, 'https://ha.local:8123/api/');
  assert.equal(request.params.ssl_ca, 'user_ca.pem');
  assert.equal(request.params.headers.Authorization, 'Bearer test-token');

  runtime.replyHttpOnce({ code: 200, body: '{"message":"API running."}' });
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
});

test('ZHA-02: resposta da API confirma Home Assistant online', () => {
  const runtime = createFakeRuntime({ inMode: 'flip' });
  loadZhaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"message":"API running."}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(countSetConfigMode(runtime, 'detached'), 1);
  assert.ok(runtime.logs.some((line) => line.includes('Home Assistant disponivel')));
});

test('ZHA-03: resposta 200 inválida não cria um falso estado online', () => {
  const runtime = createFakeRuntime({ inMode: 'detached' });
  loadZhaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.ok(runtime.logs.some((line) => line.includes('erro ao processar resposta JSON')));
});

test('ZHA-04: falha de ligação num clique activa imediatamente o fallback local', () => {
  const runtime = createFakeRuntime({ inputState: false });
  loadZhaWatchdog(runtime);
  runtime.replyHttpOnce({ code: 200, body: '{"message":"API running."}' });

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
});

test('ZHA-05: token inválido é tratado como Home Assistant offline', () => {
  const runtime = createFakeRuntime({ inputState: false });
  loadZhaWatchdog(runtime);
  runtime.replyHttpOnce({ code: 200, body: '{"message":"API running."}' });

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 401, body: '{}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.ok(runtime.logs.some((line) => line.includes('token de autenticacao invalido')));
});
