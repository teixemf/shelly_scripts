'use strict';

function createFakeRuntime(options = {}) {
  const nowStart = options.nowStart ?? 0;
  let nowMs = nowStart;

  const logs = [];
  const shellyCalls = [];
  const eventHandlers = [];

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

  function defaultShellyCall(method, params, cb) {
    shellyCalls.push({ method, params });

    if (method === 'HTTP.Request') {
      pendingHttp.push({ cb, method, params });
      return;
    }

    if (typeof cb === 'function') cb({}, 0, null);
  }

  const Shelly = {
    call: options.shellyCall || defaultShellyCall,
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

  function emitInputState(state) {
    const event = {
      component: 'input:0',
      info: { state: !!state },
    };
    for (const h of eventHandlers) h(event);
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
      Date: { now: () => nowMs },
    },
    logs,
    shellyCalls,
    pendingHttp,
    emitInputState,
    replyHttpOnce,
    advanceBy,
    getPendingHttpCount,
    getTimersSnapshot,
  };
}

module.exports = {
  createFakeRuntime,
};
