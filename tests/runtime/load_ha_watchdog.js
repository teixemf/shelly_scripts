'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHaWatchdog(runtime, config = {}) {
  const scriptPath = path.resolve(__dirname, '../../shelly_scripts/ha_watchdog.js');
  let source = fs.readFileSync(scriptPath, 'utf8');

  if (typeof config.log_verbosity_override === 'number') {
    source = source.replace(
      /const log_verbosity = \d+;/,
      `const log_verbosity = ${config.log_verbosity_override};`
    );
  }

  const context = vm.createContext({
    ha_token: config.ha_token ?? 'test-token',
    ha_port: config.ha_port ?? 8123,
    ha_domain: config.ha_domain ?? 'ha.local',
    ...runtime.contextGlobals,
  });

  vm.runInContext(source, context, { filename: 'ha_watchdog.js' });

  return context;
}

module.exports = {
  loadHaWatchdog,
};
