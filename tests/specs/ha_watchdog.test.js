'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeRuntime } = require('../runtime/fake_shelly_runtime');
const { loadHaWatchdog } = require('../runtime/load_ha_watchdog');

function countCalls(runtime, method) {
  return runtime.shellyCalls.filter((c) => c.method === method).length;
}

test('AUTO-01: arranque faz check HTTP inicial e agenda timer recorrente', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 1);
  assert.ok(runtime.pendingHttp.length >= 1);
});

test('AUTO-02: clique com sistema online configura modo detached e alimentacao on', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  const setCalls = runtime.shellyCalls.filter((c) => c.method === 'Switch.Set');
  const cfgCalls = runtime.shellyCalls.filter((c) => c.method === 'Switch.SetConfig');

  assert.ok(setCalls.some((c) => c.params.on === true));
  assert.ok(cfgCalls.some((c) => c.params.config?.in_mode === 'detached'));
});

test('AUTO-03: falha HTTP faz retry antes de concluir offline', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countCalls(runtime, 'HTTP.Request'), 1, 'nao deve lançar retry imediato sem timer');

  runtime.advanceBy(2000);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 2, 'deve haver novo check apos 2s');
});

test('AUTO-04: estado duplicado e ignorado sem novo processamento', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  const httpAfterFirst = countCalls(runtime, 'HTTP.Request');

  runtime.advanceBy(1500);
  runtime.emitInputState(true);

  const httpAfterSecond = countCalls(runtime, 'HTTP.Request');
  assert.equal(httpAfterSecond, httpAfterFirst);
  assert.ok(runtime.logs.some((l) => l.includes('IGNORADO - Estado duplicado')));
});

test('AUTO-05: durante is_processing guarda apenas ultimo pending_state', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  runtime.emitInputState(false);

  const beforeRelease = countCalls(runtime, 'HTTP.Request');
  runtime.advanceBy(1500);
  const afterRelease = countCalls(runtime, 'HTTP.Request');

  assert.equal(afterRelease, beforeRelease + 1);
  assert.ok(runtime.logs.some((l) => l.includes('Processando comando pendente')));
});

test('AUTO-06: primeira transicao offline configura flip e ativa bloqueio zigbee', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  runtime.emitInputState(false);

  runtime.replyHttpOnce({ code: 500, body: '{}' });
  runtime.advanceBy(2000);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  const cfgCalls = runtime.shellyCalls.filter((c) => c.method === 'Switch.SetConfig');
  assert.ok(cfgCalls.some((c) => c.params.config?.in_mode === 'flip'));
  assert.ok(runtime.logs.some((l) => l.includes('Primeira vez em modo offline')));
});
