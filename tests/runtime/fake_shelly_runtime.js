'use strict';

function createFakeRuntime(options = {}) {
  const nowStart = options.nowStart ?? 0;
  let nowMs = nowStart;
  let wallClockOffsetMs = 0;
  let switchOutput = options.switchOutput ?? true;
  let inputState = options.inputState ?? true;
  const switchConfig = {
    in_mode: options.inMode ?? 'detached',
    initial_state: options.initialState ?? 'on',
  };

  const logs = [];
  const shellyCalls = [];
  const eventHandlers = [];
  const rpcFailures = (options.rpcFailures || []).map((failure) => ({
    times: failure.times ?? 1,
    method: failure.method,
    errorCode: failure.errorCode ?? -1,
    errorMessage: failure.errorMessage ?? 'Injected RPC failure',
    when: failure.when,
  }));

  let nextTimerId = 1;
  const timers = new Map();

  function print(...args) {
    logs.push(args.map(String).join(' '));
  }

  const Timer = {
    set(ms, repeat, cb) {
      const id = nextTimerId++;
      timers.set(id, {
        id,
        time: nowMs + ms,
        ms,
        repeat: !!repeat,
        cb,
        cancelled: false,
      });
      return id;
    },
    clear(id) {
      timers.delete(id);
    },
  };

  const pendingHttp = [];

  function consumeRpcFailure(method, params) {
    for (const failure of rpcFailures) {
      if (failure.times <= 0) continue;
      if (failure.method !== method) continue;
      if (failure.when && !failure.when(params)) continue;

      failure.times -= 1;
      return failure;
    }

    return null;
  }

  function defaultShellyCall(method, params, cb) {
    shellyCalls.push({ method, params });

    if (method === 'HTTP.Request') {
      pendingHttp.push({ cb, method, params });
      return;
    }

    const injectedFailure = consumeRpcFailure(method, params);
    if (injectedFailure) {
      if (typeof cb === 'function') {
        cb(undefined, injectedFailure.errorCode, injectedFailure.errorMessage);
      }
      return;
    }

    if (method === 'Switch.SetConfig') {
      const applyConfig = () => {
        if (params && params.config) {
          if (typeof params.config.in_mode !== 'undefined') {
            switchConfig.in_mode = params.config.in_mode;
          }
          if (typeof params.config.initial_state !== 'undefined') {
            switchConfig.initial_state = params.config.initial_state;
          }
        }
        if (typeof cb === 'function') {
          if (options.switchConfigCallbackDelay) {
            Timer.set(options.switchConfigCallbackDelay, false, () => cb({}, 0, null));
          } else {
            cb({}, 0, null);
          }
        }
      };
      if (options.switchConfigDelay) {
        Timer.set(options.switchConfigDelay, false, applyConfig);
      } else {
        applyConfig();
      }
      return;
    }

    if (method === 'Switch.Set') {
      switchOutput = !!(params && params.on);
      if (typeof cb === 'function') cb({ was_on: !switchOutput }, 0, null);
      return;
    }

    if (method === 'Switch.Toggle') {
      switchOutput = !switchOutput;
      if (typeof cb === 'function') cb({ output: switchOutput }, 0, null);
      return;
    }

    if (method === 'Switch.GetStatus') {
      if (typeof cb === 'function') cb({ output: switchOutput }, 0, null);
      return;
    }

    if (method === 'Switch.GetConfig') {
      if (typeof cb === 'function') cb(switchConfig, 0, null);
      return;
    }

    if (method === 'Input.GetStatus') {
      if (typeof cb === 'function') cb({ state: inputState }, 0, null);
      return;
    }

    if (typeof cb === 'function') cb({}, 0, null);
  }

  const Shelly = {
    call: options.shellyCall || defaultShellyCall,
    getComponentConfig(component, id) {
      if (component !== 'switch' || id !== 0) return null;
      if (Object.hasOwn(options, 'switchConfigReading')) return options.switchConfigReading;
      return { ...switchConfig };
    },
    getComponentStatus(component, id) {
      if (component !== 'switch' || id !== 0) return null;
      if (Object.hasOwn(options, 'switchStatus')) return options.switchStatus;
      return { output: switchOutput };
    },
    addEventHandler(handler) {
      eventHandlers.push(handler);
    },
  };

  function advanceBy(ms) {
    const target = nowMs + ms;

    while (true) {
      let due = null;
      for (const timer of timers.values()) {
        if (!due || timer.time < due.time) due = timer;
      }

      if (!due || due.time > target) break;

      nowMs = due.time;
      timers.delete(due.id);
      due.cb();

      if (due.repeat && !due.cancelled) {
        due.time = nowMs + due.ms;
        timers.set(due.id, due);
      }
    }

    nowMs = target;
  }

  function emitEvent(event) {
    for (const handler of eventHandlers) handler(event);
  }

  function emitInputState(state) {
    const nextInputState = !!state;

    if (switchConfig.in_mode === 'flip' && nextInputState !== inputState) {
      switchOutput = !switchOutput;
    }

    inputState = nextInputState;

    emitEvent({
      component: 'input:0',
      info: { state: inputState },
    });
  }

  function replyHttpOnce({ code = 200, body = '{"state":"on"}' } = {}, errorCode = 0, error = null) {
    if (pendingHttp.length === 0) {
      throw new Error('Sem HTTP.Request pendente para responder');
    }
    const req = pendingHttp.shift();
    req.cb({ code, body }, errorCode, error);
  }

  function getPendingHttpCount() {
    return pendingHttp.length;
  }

  function getTimersSnapshot() {
    return Array.from(timers.values())
      .map((timer) => ({
        id: timer.id,
        time: timer.time,
        ms: timer.ms,
        repeat: timer.repeat,
      }))
      .sort((a, b) => a.time - b.time || a.id - b.id);
  }

  return {
    contextGlobals: {
      Shelly,
      Timer,
      print,
      Date: { now: () => nowMs + wallClockOffsetMs },
    },
    logs,
    shellyCalls,
    pendingHttp,
    emitEvent,
    emitInputState,
    replyHttpOnce,
    advanceBy,
    adjustWallClock(ms) {
      wallClockOffsetMs += ms;
    },
    getPendingHttpCount,
    getTimersSnapshot,
    getSwitchOutput: () => switchOutput,
    getSwitchConfig: () => ({ ...switchConfig }),
    getInputState: () => inputState,
  };
}

module.exports = {
  createFakeRuntime,
};
