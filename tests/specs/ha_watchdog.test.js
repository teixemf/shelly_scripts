'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runInContext } = require('node:vm');

const { createFakeRuntime } = require('../runtime/fake_shelly_runtime');
const { loadHaWatchdog } = require('../runtime/load_ha_watchdog');

function countCalls(runtime, method) {
  return runtime.shellyCalls.filter((call) => call.method === method).length;
}

function getCalls(runtime, method) {
  return runtime.shellyCalls.filter((call) => call.method === method);
}

function countSetConfigMode(runtime, mode) {
  return getCalls(runtime, 'Switch.SetConfig').filter(
    (call) => call.params.config?.in_mode === mode
  ).length;
}

function countSwitchSetOutput(runtime, output) {
  return getCalls(runtime, 'Switch.Set').filter((call) => call.params.on === output).length;
}

function countLogs(runtime, fragment) {
  return runtime.logs.filter((line) => line.includes(fragment)).length;
}

function completeInitialOnlineCheck(runtime) {
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
}

function completeOnlineCommand(runtime, state) {
  runtime.emitInputState(state);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
}

function finishCommandWindow(runtime) {
  runtime.advanceBy(1500);
}

function enterOfflineMode(runtime, triggerState = false) {
  runtime.emitInputState(triggerState);
  runtime.replyHttpOnce({ code: 500, body: '{}' });
}

function waitForOfflineSafetyWindow(runtime) {
  runtime.advanceBy(3000);
}

test('AUTO-01: arranque faz check HTTP inicial e agenda o próximo após a resposta', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 1);
  const request = getCalls(runtime, 'HTTP.Request')[0].params;
  assert.equal(request.url, 'http://ha.local:8123/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state');
  assert.equal(Object.hasOwn(request, 'ssl_ca'), false);
  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.deepEqual(runtime.getTimersSnapshot(), []);
  completeInitialOnlineCheck(runtime);
  assert.deepEqual(runtime.getTimersSnapshot(), [
    { id: 1, time: 300000, ms: 300000, repeat: false },
  ]);
});

test('HTTPS com CA integrada valida Zigbee2MQTT e mantém o controlo local após falha TLS', () => {
  const runtime = createFakeRuntime({ inMode: 'flip', inputState: true });
  loadHaWatchdog(runtime, { ha_scheme: 'https', ha_port: 443 });

  completeInitialOnlineCheck(runtime);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');

  runtime.emitInputState(false);
  runtime.replyHttpOnce({}, -1, 'Falha de validação do certificado');

  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(runtime.getSwitchOutput(), false);
  assert.equal(runtime.getPendingHttpCount(), 0);
  const requests = getCalls(runtime, 'HTTP.Request');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].params, requests[1].params);
  for (const { params } of requests) {
    assert.equal(params.url, 'https://ha.local:443/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state');
    assert.equal(params.ssl_ca, null);
    assert.equal(params.timeout, 1);
    assert.equal(params.headers.Authorization, 'Bearer test-token');
  }
});

test('HTTPS mantém o protocolo ao repetir uma verificação de fundo após uma falha TLS', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { ha_scheme: 'https' });

  runtime.replyHttpOnce({}, -1, 'Falha de validação do certificado');
  runtime.advanceBy(2000);
  runtime.replyHttpOnce({}, -1, 'Falha de validação do certificado');

  const requests = getCalls(runtime, 'HTTP.Request');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].params.url, 'https://ha.local:8123/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state');
  assert.equal(requests[1].params.url, requests[0].params.url);
  assert.equal(requests[1].params.ssl_ca, null);
  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
});

test('configuração manual inválida não envia o token e mantém o controlo local', () => {
  for (const config of [{ ha_scheme: 'invalid' }, { ha_scheme: 'https', ha_tls_ca: '*' }]) {
    const runtime = createFakeRuntime();
    loadHaWatchdog(runtime, config);

    assert.equal(countCalls(runtime, 'HTTP.Request'), 0);
    assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  }
});

test('AUTO-01B: arranque em flip com HA online reconcilia detached antes do primeiro clique', () => {
  const runtime = createFakeRuntime({
    inMode: 'flip',
    switchOutput: true,
    inputState: false,
  });
  loadHaWatchdog(runtime);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(runtime.getSwitchOutput(), true);
  assert.equal(countSetConfigMode(runtime, 'detached'), 1);
  assert.ok(countSwitchSetOutput(runtime, true) >= 1);

  runtime.emitInputState(true);

  assert.equal(runtime.getSwitchOutput(), true);
  assert.equal(runtime.getPendingHttpCount(), 1);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(runtime.getSwitchOutput(), true);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
});

test('o arranque lê o modo sem RPC e evita regravar uma configuração já alinhada', () => {
  const cases = [
    { inMode: 'detached', mode: 'online', bridgeState: 'on' },
    { inMode: 'flip', mode: 'offline', bridgeState: 'off' },
  ];
  for (const { inMode, mode, bridgeState } of cases) {
    const runtime = createFakeRuntime({ inMode });
    const context = loadHaWatchdog(runtime);

    assert.equal(runInContext('current_mode', context), mode);
    assert.equal(countCalls(runtime, 'Switch.GetConfig'), 0);
    assert.equal(countCalls(runtime, 'Switch.SetConfig'), 0);

    runtime.replyHttpOnce({ code: 200, body: JSON.stringify({ state: bridgeState }) });

    assert.equal(runtime.getSwitchConfig().in_mode, inMode);
    assert.equal(countCalls(runtime, 'Switch.SetConfig'), 0);
  }
});

test('uma configuração ausente ou desconhecida mantém o modo indeterminado até à reconciliação', () => {
  for (const switchConfigReading of [null, {}, { in_mode: 'momentary' }]) {
    const runtime = createFakeRuntime({ inMode: 'flip', switchConfigReading });
    const context = loadHaWatchdog(runtime);

    assert.equal(runInContext('current_mode', context), 'unknown');
    assert.equal(countCalls(runtime, 'Switch.SetConfig'), 0);

    completeInitialOnlineCheck(runtime);

    assert.equal(runInContext('current_mode', context), 'online');
    assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
    assert.equal(countSetConfigMode(runtime, 'detached'), 1);
  }
});

test('AUTO-02: clique com sistema online mantem relay ligado e modo detached', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  const switchSetCallsBeforeClick = countCalls(runtime, 'Switch.Set');
  completeOnlineCommand(runtime, true);

  assert.equal(countCalls(runtime, 'Switch.Set'), switchSetCallsBeforeClick);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(runtime.getSwitchOutput(), true);
});

test('HWD-203A: verbosidade default inclui logs de debug em online estavel', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  finishCommandWindow(runtime);
  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  assert.equal(countLogs(runtime, 'Modo online: controlo via Home Assistant. Estado do relé não alterado.'), 1);
});

test('HWD-203B: verbosidade debug inclui logs detalhados em online estavel', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  finishCommandWindow(runtime);
  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  assert.equal(countLogs(runtime, 'Modo online: controlo via Home Assistant. Estado do relé não alterado.'), 1);
});

test('HWD-203C: verbosidade desligada suprime logs de erro e de info', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 0 });

  assert.equal(countLogs(runtime, 'SMART SWITCH FALLBACK - Sistema Inicializado'), 0);

  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countLogs(runtime, 'Verificacao falhou'), 0);
  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 0);
});

test('HWD-203D: quando print nao existe, logs usam console.log', () => {
  const runtime = createFakeRuntime();
  const logs = [];

  delete runtime.contextGlobals.print;
  runtime.contextGlobals.console = {
    log(message) {
      logs.push(String(message));
    },
  };

  loadHaWatchdog(runtime);

  assert.ok(logs.some((line) => line.includes('SMART SWITCH FALLBACK - Sistema Inicializado')));
});

test('AUTO-03B: resposta explicita de Zigbee2MQTT desconectado entra logo em offline sem retry', () => {
  const runtime = createFakeRuntime({ inputState: false });
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  runtime.emitInputState(true);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"off"}' });

  assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
  assert.equal(runtime.getPendingHttpCount(), 0);
  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 0);
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.equal(countSwitchSetOutput(runtime, false), 1);
  assert.equal(countCalls(runtime, 'Switch.Toggle'), 0);
  assert.ok(runtime.logs.some((line) => line.includes('Verificacao de conectividade concluida: OFFLINE')));
});

test('AUTO-03C: clique com HA offline entra logo em offline sem retry de 2s', () => {
  const runtime = createFakeRuntime({ inputState: false });
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
  assert.equal(runtime.getPendingHttpCount(), 0);
  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 0);
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.equal(countSwitchSetOutput(runtime, false), 1);
  assert.equal(countCalls(runtime, 'Switch.Toggle'), 0);
  assert.ok(runtime.logs.some((line) => line.includes('Verificacao de conectividade concluida: OFFLINE')));
});

test('AUTO-04: estado duplicado e ignorado sem novo processamento', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  completeOnlineCommand(runtime, true);

  const httpAfterFirst = countCalls(runtime, 'HTTP.Request');

  finishCommandWindow(runtime);
  runtime.emitInputState(true);

  const httpAfterSecond = countCalls(runtime, 'HTTP.Request');

  assert.equal(httpAfterSecond, httpAfterFirst);
  assert.ok(runtime.logs.some((line) => line.includes('IGNORADO - Estado duplicado')));
});

const invalidInputEvents = [
  { component: 'input:0' },
  { component: 'input:0', info: null },
  { component: 'input:0', info: {} },
  { component: 'input:0', info: { state: null } },
  { component: 'input:0', info: { state: 0 } },
  { component: 'input:0', info: { state: 'false' } },
  { component: 'input:0', info: { state: {} } },
];

test('eventos de input sem estado booleano são ignorados entre comandos', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime);
  completeInitialOnlineCheck(runtime);
  completeOnlineCommand(runtime, true);
  finishCommandWindow(runtime);

  const requestsBefore = countCalls(runtime, 'HTTP.Request');
  for (const event of invalidInputEvents) {
    runtime.emitEvent(event);
    assert.equal(countCalls(runtime, 'HTTP.Request'), requestsBefore);
    assert.equal(runInContext('pending_state', context), null);
    assert.equal(runInContext('last_processed_state', context), true);
  }
});

test('eventos de input inválidos não substituem um clique booleano em espera', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime);
  completeInitialOnlineCheck(runtime);
  completeOnlineCommand(runtime, true);
  runtime.emitInputState(false);

  const requestsBefore = countCalls(runtime, 'HTTP.Request');
  for (const event of invalidInputEvents) {
    runtime.emitEvent(event);
    assert.equal(countCalls(runtime, 'HTTP.Request'), requestsBefore);
    assert.equal(runInContext('pending_state', context), false);
    assert.equal(runInContext('last_processed_state', context), true);
  }

  finishCommandWindow(runtime);
  assert.equal(countCalls(runtime, 'HTTP.Request'), requestsBefore + 1);
  runtime.replyHttpOnce();
  assert.equal(runInContext('last_processed_state', context), false);
});

test('AUTO-05: durante is_processing varios cliques guardam apenas o ultimo pending_state', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  completeOnlineCommand(runtime, true);

  runtime.emitInputState(false);
  runtime.emitInputState(true);
  runtime.emitInputState(false);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
  assert.ok(countLogs(runtime, 'Comando em espera') >= 3);

  finishCommandWindow(runtime);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 3);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  const httpAfterPending = countCalls(runtime, 'HTTP.Request');
  runtime.emitInputState(false);

  assert.equal(countCalls(runtime, 'HTTP.Request'), httpAfterPending);
  assert.equal(countLogs(runtime, 'Processando comando pendente'), 1);
  assert.ok(runtime.logs.some((line) => line.includes('IGNORADO - Estado duplicado')));
});

test('AUTO-06: primeira transicao offline configura flip e termina bloqueio Zigbee', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime, false);

  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.ok(runtime.logs.some((line) => line.includes('Primeira vez em modo offline')));

  runtime.advanceBy(2999);
  assert.ok(!runtime.logs.some((line) => line.includes('Bloqueio de seguranca terminado')));

  runtime.advanceBy(1);
  assert.ok(runtime.logs.some((line) => line.includes('Bloqueio de seguranca terminado')));
});

test('AUTO-06B: clique que provoca a entrada em offline aplica logo o estado local pedido', () => {
  for (const switchOutput of [true, false]) {
    const runtime = createFakeRuntime({ inputState: false, switchOutput });
    loadHaWatchdog(runtime);

    completeInitialOnlineCheck(runtime);
    assert.equal(runtime.getSwitchOutput(), switchOutput);

    enterOfflineMode(runtime, true);
    runtime.emitInputState(true);

    assert.equal(countSetConfigMode(runtime, 'flip'), 1);
    assert.equal(runtime.getSwitchOutput(), !switchOutput);
    assert.equal(countSwitchSetOutput(runtime, !switchOutput), 1);
    assert.equal(countCalls(runtime, 'Switch.Set'), 1);
    assert.equal(countCalls(runtime, 'Switch.Toggle'), 0);
    assert.equal(countCalls(runtime, 'Switch.GetStatus'), 0);
  }
});

test('uma leitura inválida da saída permite entrar em flip sem inverter o relé', () => {
  for (const switchStatus of [null, {}, { output: null }, { output: 'false' }, { output: 0 }]) {
    const runtime = createFakeRuntime({ inputState: false, switchOutput: true, switchStatus });
    loadHaWatchdog(runtime);
    completeInitialOnlineCheck(runtime);

    enterOfflineMode(runtime, true);

    assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
    assert.equal(runtime.getSwitchOutput(), true);
    assert.equal(countCalls(runtime, 'Switch.Set'), 0);
    assert.equal(countCalls(runtime, 'Switch.Toggle'), 0);
    assert.equal(countCalls(runtime, 'Switch.GetStatus'), 0);

    waitForOfflineSafetyWindow(runtime);
    runtime.emitInputState(false);
    runtime.replyHttpOnce({ code: 500, body: '{}' });
    assert.equal(runtime.getSwitchOutput(), false);
    assert.equal(countCalls(runtime, 'Switch.Set'), 0);
  }
});

test('AUTO-07: novo clique em offline estavel nao reconfigura flip outra vez', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime, false);
  finishCommandWindow(runtime);
  runtime.advanceBy(1500);

  const flipCallsBefore = countSetConfigMode(runtime, 'flip');

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countSetConfigMode(runtime, 'flip'), flipCallsBefore);
});

test('AUTO-08: timer, clique e retry nao podem deixar mais de um HTTP.Request pendente', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  runtime.advanceBy(300000);

  assert.equal(runtime.getPendingHttpCount(), 1);

  runtime.replyHttpOnce({ code: 500, body: '{}' });
  assert.equal(runtime.getPendingHttpCount(), 0);

  runtime.emitInputState(true);
  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), 3);

  runtime.advanceBy(298000);
  assert.equal(runtime.getPendingHttpCount(), 1);
});

test('AUTO-09: uma verificação de fundo não duplica o pedido iniciado por um clique', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  const httpBeforeOverlap = countCalls(runtime, 'HTTP.Request');

  runtime.emitInputState(true);
  context.do_online_check();

  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), httpBeforeOverlap + 1);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  assert.equal(runtime.getPendingHttpCount(), 0);
  assert.equal(countCalls(runtime, 'HTTP.Request'), httpBeforeOverlap + 1);
  assert.equal(countLogs(runtime, 'Verificacao de conectividade concluida: ONLINE'), 1);
  assert.equal(countLogs(runtime, 'COMANDO CONCLUIDO - Sistema pronto'), 1);
});

test('AUTO-10: uma falha transitória recupera no retry sem mudar a cadência ou o modo', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime);
  completeInitialOnlineCheck(runtime);
  runtime.advanceBy(300000);

  runtime.replyHttpOnce({ code: 500, body: '{}' });
  assert.equal(runInContext('online_status', context), 1);
  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 1);
  runtime.advanceBy(2000);
  completeInitialOnlineCheck(runtime);

  assert.equal(runtime.getPendingHttpCount(), 0);
  assert.equal(runInContext('online_status', context), 1);
  assert.equal(countCalls(runtime, 'Switch.SetConfig'), 0);
  assert.equal(runtime.getTimersSnapshot()[0].ms, 300000);
});

test('AUTO-11: em online estavel cliques repetidos nao regravam detached', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  completeOnlineCommand(runtime, true);
  finishCommandWindow(runtime);

  const detachedCallsBefore = countSetConfigMode(runtime, 'detached');

  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(countSetConfigMode(runtime, 'detached'), detachedCallsBefore);
});

test('HWD-102: clique em online estavel nao faz Switch.Set redundante', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  finishCommandWindow(runtime);

  const switchSetCallsBeforeClick = countCalls(runtime, 'Switch.Set');

  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  assert.equal(countCalls(runtime, 'Switch.Set'), switchSetCallsBeforeClick);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(runtime.getSwitchOutput(), true);
});

test('AUTO-12: em offline estavel cliques repetidos nao regravam flip', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime, false);
  finishCommandWindow(runtime);
  runtime.advanceBy(1500);

  const flipCallsBefore = countSetConfigMode(runtime, 'flip');

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countSetConfigMode(runtime, 'flip'), flipCallsBefore);
});

test('AUTO-13: um clique durante a verificação de fundo partilha o pedido em curso', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  runtime.advanceBy(300000);
  runtime.emitInputState(true);

  assert.equal(runtime.getPendingHttpCount(), 1);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  finishCommandWindow(runtime);
  assert.ok(runtime.logs.some((line) => line.includes('COMANDO CONCLUIDO')));
});

test('AUTO-14: clique durante retry pendente cancela a espera e preserva o ultimo estado', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  context.do_online_check();
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  runtime.emitInputState(true);
  runtime.emitInputState(false);
  assert.equal(runtime.getPendingHttpCount(), 1);

  runtime.replyHttpOnce({ code: 500, body: '{}' });
  finishCommandWindow(runtime);

  assert.equal(runtime.getPendingHttpCount(), 0);
  assert.equal(runtime.getSwitchOutput(), true);

  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 1);
});

test('AUTO-15: clique durante check inicial reaproveita o mesmo resultado sem novo pedido', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), 1);

  runtime.emitInputState(true);

  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), 1);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });
  finishCommandWindow(runtime);

  assert.equal(countLogs(runtime, 'Verificacao de conectividade concluida: ONLINE'), 1);
  assert.equal(countLogs(runtime, 'COMANDO CONCLUIDO - Sistema pronto'), 1);
  assert.equal(runtime.getPendingHttpCount(), 0);
});

test('um clique durante o arranque partilha a reconciliação pendente sem duplicar a escrita', () => {
  for (const clickBeforeResponse of [true, false]) {
    const runtime = createFakeRuntime({ inMode: 'flip', inputState: false, switchConfigDelay: 10 });
    loadHaWatchdog(runtime);

    if (clickBeforeResponse) runtime.emitInputState(true);
    completeInitialOnlineCheck(runtime);
    if (!clickBeforeResponse) runtime.emitInputState(true);

    assert.equal(countCalls(runtime, 'HTTP.Request'), 1);
    assert.equal(countSetConfigMode(runtime, 'detached'), 1);
    assert.equal(countCalls(runtime, 'Switch.Set'), 0);

    runtime.advanceBy(10);
    finishCommandWindow(runtime);

    assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
    assert.equal(countSetConfigMode(runtime, 'detached'), 1);
    assert.equal(countSwitchSetOutput(runtime, true), 1);
    assert.equal(countLogs(runtime, 'Verificacao de conectividade concluida: ONLINE'), 1);
    assert.equal(countLogs(runtime, 'COMANDO CONCLUIDO - Sistema pronto'), 1);
  }
});

test('AUTO-16: clique anexado a check partilhado privilegia fast-fail sem abrir segundo fluxo', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  runtime.advanceBy(300000);
  runtime.emitInputState(true);

  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), 2);

  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 0);
  assert.equal(countLogs(runtime, 'Verificacao de conectividade concluida: OFFLINE'), 1);
  assert.equal(runtime.getPendingHttpCount(), 0);
  finishCommandWindow(runtime);

  assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
  assert.equal(countLogs(runtime, 'COMANDO CONCLUIDO - Sistema pronto'), 1);
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
});

test('AUTO-17: offline estavel nao reabre bloqueio Zigbee nem repete a mensagem de primeira entrada', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime, false);

  assert.equal(countLogs(runtime, 'Primeira vez em modo offline'), 1);

  finishCommandWindow(runtime);
  runtime.advanceBy(1500);
  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countLogs(runtime, 'Primeira vez em modo offline'), 1);
  assert.equal(countLogs(runtime, 'Bloqueio de seguranca terminado'), 1);
});

test('AUTO-17B: clique OFF que devolve conectividade nao religa a carga ao voltar para detached', () => {
  const runtime = createFakeRuntime();
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime, false);
  finishCommandWindow(runtime);
  waitForOfflineSafetyWindow(runtime);

  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(runtime.getSwitchOutput(), false);
  runtime.emitInputState(true);
  assert.equal(runtime.getSwitchOutput(), true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });
  finishCommandWindow(runtime);

  const setOnCallsBeforeRecovery = getCalls(runtime, 'Switch.Set').filter(
    (call) => call.params.on === true
  ).length;

  runtime.emitInputState(false);
  assert.equal(runtime.getSwitchOutput(), false);

  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(runtime.getSwitchOutput(), false);
  assert.equal(
    getCalls(runtime, 'Switch.Set').filter((call) => call.params.on === true).length,
    setOnCallsBeforeRecovery
  );
});

test('acertos da hora não alteram a proteção de duplicados antes, aos e após os 250 ms', () => {
  for (const clockAdjustment of [3600000, -3600000]) {
    const runtime = createFakeRuntime({ inMode: 'flip', inputState: false });
    const context = loadHaWatchdog(runtime);
    runtime.replyHttpOnce({ code: 200, body: '{"state":"off"}' });
    completeOnlineCommand(runtime, true);
    assert.equal(runtime.getSwitchConfig().in_mode, 'detached');

    runtime.advanceBy(100);
    runtime.adjustWallClock(clockAdjustment);
    runtime.advanceBy(149);
    runtime.emitInputState(true);
    assert.equal(runInContext('pending_state', context), null);
    assert.equal(countLogs(runtime, 'edge de transicao ja tratado'), 1);

    runtime.advanceBy(1);
    runtime.emitInputState(true);
    assert.equal(runInContext('pending_state', context), null);
    assert.equal(countLogs(runtime, 'edge de transicao ja tratado'), 2);

    runtime.advanceBy(1);
    runtime.emitInputState(true);
    assert.equal(runInContext('pending_state', context), true);
    assert.equal(countLogs(runtime, 'edge de transicao ja tratado'), 2);

    finishCommandWindow(runtime);
    assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
  }
});

test('entrada em flip mantém a guarda, a janela Zigbee e a cadência com três temporizadores', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime);
  completeInitialOnlineCheck(runtime);
  enterOfflineMode(runtime);

  assert.deepEqual(runtime.getTimersSnapshot().map((timer) => timer.ms), [251, 1500, 30000]);
  runtime.advanceBy(250);
  assert.equal(runInContext('guarded_input_state', context), false);
  runtime.advanceBy(1);
  assert.equal(runInContext('guarded_input_state', context), null);
  assert.equal(runtime.getTimersSnapshot().length, 3);

  runtime.advanceBy(2748);
  assert.equal(runInContext('zigbee_initializing', context), true);
  runtime.advanceBy(1);
  assert.equal(runInContext('zigbee_initializing', context), false);
  assert.equal(runtime.getTimersSnapshot().length, 1);
});

test('AUTO-20: clique que chega com retry pendente promove o ciclo para fast-fail sem nova espera', () => {
  const runtime = createFakeRuntime({ inputState: false });
  const context = loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  context.do_online_check();
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 1);
  assert.equal(runtime.getPendingHttpCount(), 0);

  runtime.emitInputState(true);

  assert.equal(runtime.getPendingHttpCount(), 1);
  assert.equal(countCalls(runtime, 'HTTP.Request'), 3);

  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countLogs(runtime, 'Verificacao inconclusiva, nova tentativa dentro de 2s'), 1);
  assert.equal(countLogs(runtime, 'Verificacao de conectividade concluida: OFFLINE'), 1);
  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.equal(countSwitchSetOutput(runtime, false), 1);
  assert.equal(runtime.getPendingHttpCount(), 0);
});

test('AUTO-21: falha em Switch.SetConfig para offline nao marca o modo nem bloqueia nova tentativa', () => {
  const runtime = createFakeRuntime({
    rpcFailures: [
      {
        method: 'Switch.SetConfig',
        times: 1,
        when: (params) => params.config?.in_mode === 'flip',
        errorCode: -103,
        errorMessage: 'flip failed',
      },
    ],
  });
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);
  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 500, body: '{}' });
  finishCommandWindow(runtime);

  assert.equal(countSetConfigMode(runtime, 'flip'), 1);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(countLogs(runtime, 'Falha em Switch.SetConfig: -103 (flip failed)'), 1);
  assert.equal(countLogs(runtime, 'Comando nao confirmado - estado interno mantido'), 1);
  assert.equal(countLogs(runtime, 'Primeira vez em modo offline'), 0);

  runtime.emitInputState(false);
  runtime.replyHttpOnce({ code: 500, body: '{}' });

  assert.equal(countSetConfigMode(runtime, 'flip'), 2);
  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
});

test('AUTO-22: falha em Switch.SetConfig para online no arranque volta a tentar detached no primeiro clique util', () => {
  const runtime = createFakeRuntime({
    inMode: 'flip',
    switchOutput: true,
    inputState: false,
    rpcFailures: [
      {
        method: 'Switch.SetConfig',
        times: 1,
        when: (params) => params.config?.in_mode === 'detached',
        errorCode: -104,
        errorMessage: 'detached failed',
      },
    ],
  });
  loadHaWatchdog(runtime);

  completeInitialOnlineCheck(runtime);

  assert.equal(countSetConfigMode(runtime, 'detached'), 1);
  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
  assert.equal(countSwitchSetOutput(runtime, true), 0);
  assert.equal(countLogs(runtime, 'Falha em Switch.SetConfig: -104 (detached failed)'), 1);

  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 200, body: '{"state":"on"}' });

  assert.equal(countSetConfigMode(runtime, 'detached'), 2);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(countSwitchSetOutput(runtime, true), 0);
});

test('AUTO-23: falha em Switch.Set no clique de transicao nao marca o estado como concluido', () => {
  const runtime = createFakeRuntime({
    switchOutput: true,
    inputState: false,
    rpcFailures: [
      {
        method: 'Switch.Set',
        times: 1,
        when: (params) => params.on === false,
        errorCode: -105,
        errorMessage: 'set failed',
      },
    ],
  });
  loadHaWatchdog(runtime, { log_verbosity_override: 3 });

  completeInitialOnlineCheck(runtime);
  runtime.emitInputState(true);
  runtime.replyHttpOnce({ code: 500, body: '{}' });
  finishCommandWindow(runtime);

  assert.equal(countSwitchSetOutput(runtime, false), 1);
  assert.equal(runtime.getSwitchOutput(), true);
  assert.equal(countLogs(runtime, 'Falha em Switch.Set: -105 (set failed)'), 1);
  assert.equal(countLogs(runtime, 'Comando nao confirmado - estado interno mantido'), 1);

  const httpCallsBeforeRetry = countCalls(runtime, 'HTTP.Request');

  waitForOfflineSafetyWindow(runtime);
  runtime.emitInputState(true);

  assert.equal(countCalls(runtime, 'HTTP.Request'), httpCallsBeforeRetry + 1);
  assert.equal(countLogs(runtime, 'IGNORADO - Estado duplicado'), 0);
});

test('arranque offline reaplica o clique recebido em detached antes ou durante a escrita de flip', () => {
  for (const clickBeforeResponse of [true, false]) {
    const runtime = createFakeRuntime({ inputState: false, switchConfigDelay: 25 });
    loadHaWatchdog(runtime);

    if (clickBeforeResponse) runtime.emitInputState(true);
    runtime.replyHttpOnce({ body: '{"state":"off"}' });
    if (!clickBeforeResponse) runtime.emitInputState(true);
    runtime.advanceBy(25);

    assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
    assert.equal(runtime.getSwitchOutput(), false);
    assert.equal(countSwitchSetOutput(runtime, false), 1);
    assert.equal(countCalls(runtime, 'HTTP.Request'), 1);
  }
});

test('só duas falhas seguidas numa verificação de fundo mudam a cadência online para 30 s', () => {
  const runtime = createFakeRuntime();
  const context = loadHaWatchdog(runtime);
  completeInitialOnlineCheck(runtime);

  runtime.advanceBy(300000);
  runtime.replyHttpOnce({}, -1, 'timeout');
  assert.equal(runInContext('online_status', context), 1);

  runtime.advanceBy(2000);
  runtime.replyHttpOnce({}, -1, 'timeout');
  assert.equal(runInContext('online_status', context), 0);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  runtime.advanceBy(29999);
  assert.equal(runtime.getPendingHttpCount(), 0);
  runtime.advanceBy(1);
  assert.equal(runtime.getPendingHttpCount(), 1);
  completeInitialOnlineCheck(runtime);
  assert.equal(runtime.getTimersSnapshot()[0].ms, 300000);
});

test('a entrada em flip aplica o efeito acumulado dos cliques recebidos em detached', () => {
  for (const clickCount of [1, 2, 3]) {
    for (const clickDuringWrite of [false, true]) {
      const runtime = createFakeRuntime({ inputState: false, switchConfigDelay: 25 });
      const context = loadHaWatchdog(runtime);
      completeInitialOnlineCheck(runtime);

      runtime.emitInputState(true);
      if (clickDuringWrite) runtime.replyHttpOnce({}, -1, 'timeout');
      for (let click = 2; click <= clickCount; click++) {
        runtime.emitInputState(click % 2 === 1);
      }
      if (!clickDuringWrite) runtime.replyHttpOnce({}, -1, 'timeout');
      runtime.advanceBy(25);

      assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
      assert.equal(runtime.getSwitchOutput(), clickCount % 2 === 0);
      assert.equal(countCalls(runtime, 'Switch.Set'), clickCount % 2);
      assert.equal(runInContext('last_processed_state', context), clickCount % 2 === 1);
      runtime.advanceBy(3000);
      assert.equal(countCalls(runtime, 'HTTP.Request'), 2);
    }
  }
});

test('arranque offline evita uma escrita quando o clique já actuou em flip antes da confirmação', () => {
  const runtime = createFakeRuntime({ inputState: false, switchConfigCallbackDelay: 25 });
  const context = loadHaWatchdog(runtime);
  runtime.replyHttpOnce({ body: '{"state":"off"}' });
  assert.equal(runtime.getSwitchConfig().in_mode, 'flip');

  runtime.emitInputState(true);
  assert.equal(runtime.getSwitchOutput(), false);
  runtime.advanceBy(25);

  assert.equal(runtime.getSwitchOutput(), false);
  assert.equal(countCalls(runtime, 'Switch.Set'), 0);
  assert.equal(runInContext('last_processed_state', context), true);
});
