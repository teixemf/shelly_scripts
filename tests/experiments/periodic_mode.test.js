'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runInContext } = require('node:vm');

const { createFakeRuntime } = require('../runtime/fake_shelly_runtime');
const { loadHaWatchdog } = require('../runtime/load_ha_watchdog');

const modeWriteDelay = 25;

function replyConnectivity(runtime, available) {
  runtime.replyHttpOnce({ code: 200, body: JSON.stringify({ state: available ? 'on' : 'off' }) });
}

function replyConnectionFailure(runtime) {
  runtime.replyHttpOnce({}, -1, 'Home Assistant indisponível');
}

function startScenario(automatic, options = {}) {
  const runtime = createFakeRuntime({ inputState: false, switchConfigDelay: modeWriteDelay, ...options });
  const context = loadHaWatchdog(runtime);
  replyConnectivity(runtime, options.inMode !== 'flip');

  if (automatic) {
    // O protótipo aplica o resultado final em segundo plano e mantém a escrita serializada.
    runInContext(`
      const finishCheckWithoutAutomaticMode = finishOnlineCheck;
      finishOnlineCheck = function() {
         if (is_processing || zigbee_initializing) {
            finishCheckWithoutAutomaticMode();
            return;
         }
         if (online_status === 1) {
            setMode(MODE_ONLINE, finishCheckWithoutAutomaticMode);
         } else if (current_mode !== MODE_OFFLINE) {
            setMode(MODE_OFFLINE, function(success) {
               if (success) startModeWindow(null, true);
               finishCheckWithoutAutomaticMode();
            });
         } else {
            finishCheckWithoutAutomaticMode();
         }
      };
    `, context);
  }

  return { runtime, context };
}

function startPeriodicCheck({ runtime, context }) {
  const scheduled = runtime.getTimersSnapshot().find((timer) => timer.ms >= 30000);
  runtime.advanceBy(scheduled.time - runInContext('Date.now()', context));
  assert.equal(runtime.getPendingHttpCount(), 1);
}

function requestedModes(runtime) {
  return runtime.shellyCalls
    .filter(({ method }) => method === 'Switch.SetConfig')
    .map(({ params }) => params.config.in_mode);
}

function outputWrites(runtime) {
  return runtime.shellyCalls.filter(({ method }) => method === 'Switch.Set' || method === 'Switch.Toggle');
}

test('uma falha confirmada em segundo plano permite controlo local imediato no protótipo', () => {
  for (const automatic of [false, true]) {
    const scenario = startScenario(automatic);
    const { runtime } = scenario;
    startPeriodicCheck(scenario);
    replyConnectionFailure(runtime);
    assert.deepEqual(requestedModes(runtime), []);
    runtime.advanceBy(2000);
    replyConnectionFailure(runtime);
    runtime.advanceBy(modeWriteDelay + 3000);

    assert.equal(runtime.getSwitchConfig().in_mode, automatic ? 'flip' : 'detached');
    assert.equal(runtime.getSwitchOutput(), true);

    runtime.emitInputState(true);
    assert.equal(runtime.getSwitchOutput(), !automatic);
    runtime.advanceBy(1000);
    replyConnectionFailure(runtime);
    runtime.advanceBy(modeWriteDelay);

    assert.equal(runtime.getSwitchOutput(), false);
    assert.deepEqual(requestedModes(runtime), ['flip']);
    assert.equal(outputWrites(runtime).length, automatic ? 0 : 1);
  }
});

test('uma falha transitória gera zero escritas e quatro transições confirmadas geram quatro no protótipo', () => {
  for (const automatic of [false, true]) {
    const scenario = startScenario(automatic);
    const { runtime } = scenario;
    startPeriodicCheck(scenario);
    replyConnectionFailure(runtime);
    runtime.advanceBy(2000);
    replyConnectivity(runtime, true);
    assert.deepEqual(requestedModes(runtime), []);

    for (const available of [false, false, true, true, false, false, true, true]) {
      startPeriodicCheck(scenario);
      replyConnectivity(runtime, available);
      runtime.advanceBy(modeWriteDelay);
    }

    assert.deepEqual(requestedModes(runtime), automatic ? ['flip', 'detached', 'flip', 'detached'] : []);
    assert.equal(outputWrites(runtime).length, 0);
  }
});

test('a recuperação automática com o relé desligado impede que o clique seguinte volte a alimentar a lâmpada', () => {
  for (const automatic of [false, true]) {
    const scenario = startScenario(automatic, { inMode: 'flip', switchOutput: false });
    const { runtime } = scenario;
    startPeriodicCheck(scenario);
    replyConnectivity(runtime, true);
    runtime.advanceBy(modeWriteDelay);

    assert.equal(runtime.getSwitchOutput(), false);
    assert.equal(runtime.getSwitchConfig().in_mode, automatic ? 'detached' : 'flip');
    runtime.emitInputState(true);
    replyConnectivity(runtime, true);
    runtime.advanceBy(modeWriteDelay);

    assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
    assert.equal(runtime.getSwitchOutput(), !automatic);
    assert.equal(outputWrites(runtime).length, 0);
  }
});

test('o clique durante a escrita automática de flip pode ficar sem efeito apesar de ser processado', () => {
  for (const automatic of [false, true]) {
    const scenario = startScenario(automatic);
    const { runtime, context } = scenario;
    startPeriodicCheck(scenario);
    replyConnectivity(runtime, false);
    runtime.advanceBy(10);

    assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
    runtime.emitInputState(true);
    if (!automatic) replyConnectivity(runtime, false);
    runtime.advanceBy(modeWriteDelay);

    assert.equal(runtime.getSwitchConfig().in_mode, 'flip');
    assert.equal(runInContext('last_processed_state', context), true);
    assert.equal(runtime.getSwitchOutput(), automatic);
    assert.equal(outputWrites(runtime).length, automatic ? 0 : 1);
  }
});

test('os cliques pendentes e a proteção de duplicados mantêm-se quando um clique partilha a verificação', () => {
  for (const automatic of [false, true]) {
    const scenario = startScenario(automatic);
    const { runtime, context } = scenario;
    startPeriodicCheck(scenario);
    runtime.emitInputState(true);
    replyConnectivity(runtime, false);
    runtime.emitInputState(false);
    runtime.emitInputState(true);
    assert.equal(runInContext('pending_state', context), true);

    runtime.advanceBy(modeWriteDelay);
    runtime.emitEvent({ component: 'input:0', info: { state: true } });
    assert.ok(runtime.logs.some((line) => line.includes('edge de transicao ja tratado')));
    runtime.advanceBy(1500);

    assert.equal(runInContext('pending_state', context), null);
    assert.deepEqual(requestedModes(runtime), ['flip']);
    assert.equal(outputWrites(runtime).length, 1);
    assert.equal(runtime.getSwitchOutput(), false);
  }
});
