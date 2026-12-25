'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runInContext } = require('node:vm');

const { createFakeRuntime } = require('../runtime/fake_shelly_runtime');
const { loadHaWatchdog } = require('../runtime/load_ha_watchdog');

const zigbeeStartupMs = 3000;
const connectivityDelayMs = 100;
const modeWriteDelayMs = 25;

function prepareRecovery({ restoreSupply, switchOutput }) {
  const runtime = createFakeRuntime({
    inMode: 'flip',
    inputState: false,
    switchOutput,
    switchConfigDelay: modeWriteDelayMs,
  });
  const context = loadHaWatchdog(runtime);
  runtime.replyHttpOnce({ body: '{"state":"off"}' });

  if (restoreSupply) {
    runInContext(`
      const applyOnlineCommandPreservingSupply = applyOnlineCommand;
      applyOnlineCommand = function(state, callback) {
         const recovering = current_mode === MODE_OFFLINE;
         applyOnlineCommandPreservingSupply(state, function(success) {
            if (success && recovering && getSwitchOutput() === false) {
               applySwitchOutput(true, callback);
               return;
            }
            callback(success);
         });
      };
    `, context);
  }

  let powerSince = switchOutput ? -zigbeeStartupMs : null;
  const now = runtime.contextGlobals.Date.now;

  return {
    runtime,
    observeSupply() {
      if (!runtime.getSwitchOutput()) {
        powerSince = null;
      } else if (powerSince === null) {
        powerSince = now();
      }
    },
    // Modelo da disponibilidade Zigbee, sem simular os tempos reais de emparelhamento.
    sendHaTurnOn() {
      assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
      if (powerSince === null) return 'sem alimentação';
      if (now() - powerSince < zigbeeStartupMs) return 'a iniciar';
      return 'recebido';
    },
  };
}

function finishRecovery(runtime) {
  runtime.advanceBy(connectivityDelayMs);
  runtime.replyHttpOnce();
  runtime.advanceBy(modeWriteDelayMs);
  assert.equal(runtime.getSwitchConfig().in_mode, 'detached');
  assert.equal(runtime.getSwitchConfig().initial_state, 'on');
}

function writesToPowerOn(runtime) {
  return runtime.shellyCalls.filter(({ method, params }) => method === 'Switch.Set' && params.on).length;
}

test('um clique que desliga a saída distingue preservar de repor a alimentação', () => {
  for (const restoreSupply of [false, true]) {
    const scenario = prepareRecovery({ restoreSupply, switchOutput: true });
    const { runtime } = scenario;

    runtime.emitInputState(true);
    scenario.observeSupply();
    assert.equal(runtime.getSwitchOutput(), false);

    finishRecovery(runtime);
    scenario.observeSupply();
    assert.equal(runtime.getSwitchOutput(), restoreSupply);
    assert.equal(writesToPowerOn(runtime), restoreSupply ? 1 : 0);
    assert.equal(scenario.sendHaTurnOn(), restoreSupply ? 'a iniciar' : 'sem alimentação');

    runtime.advanceBy(zigbeeStartupMs - 1);
    assert.equal(scenario.sendHaTurnOn(), restoreSupply ? 'a iniciar' : 'sem alimentação');
    runtime.advanceBy(1);
    assert.equal(scenario.sendHaTurnOn(), restoreSupply ? 'recebido' : 'sem alimentação');
  }
});

test('um clique que liga a saída inicia o arranque Zigbee antes de regressar a detached', () => {
  for (const restoreSupply of [false, true]) {
    const scenario = prepareRecovery({ restoreSupply, switchOutput: false });
    const { runtime } = scenario;

    runtime.emitInputState(true);
    scenario.observeSupply();
    assert.equal(runtime.getSwitchOutput(), true);

    finishRecovery(runtime);
    scenario.observeSupply();
    assert.equal(runtime.getSwitchOutput(), true);
    assert.equal(writesToPowerOn(runtime), 0);
    assert.equal(scenario.sendHaTurnOn(), 'a iniciar');

    runtime.advanceBy(zigbeeStartupMs - connectivityDelayMs - modeWriteDelayMs - 1);
    assert.equal(scenario.sendHaTurnOn(), 'a iniciar');
    runtime.advanceBy(1);
    assert.equal(scenario.sendHaTurnOn(), 'recebido');
  }
});
