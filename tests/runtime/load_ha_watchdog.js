'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHaWatchdog(runtime, config = {}) {
  const scriptFilename = config.script_filename ?? 'ha_watchdog.js';
  const scriptPath = path.resolve(__dirname, '../../shelly_scripts', scriptFilename);
  const source = fs.readFileSync(scriptPath, 'utf8');

  const context = vm.createContext({
    ha_token: config.ha_token ?? 'test-token',
    ha_port: config.ha_port ?? 8123,
    ha_domain: config.ha_domain ?? 'ha.local',
    log_verbosity: config.log_verbosity_override ?? 3,
    ...runtime.contextGlobals,
  });

  vm.runInContext(source, context, { filename: scriptFilename });

  return context;
}

module.exports = {
  loadHaWatchdog,
};
