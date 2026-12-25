'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHaWatchdog(runtime, config = {}) {
  const scriptPath = path.resolve(__dirname, '../../shelly_scripts/ha_watchdog.js');
  const source = fs.readFileSync(scriptPath, 'utf8');

  const context = vm.createContext({
    ha_token: config.ha_token ?? 'test-token',
    ha_port: config.ha_port ?? 8123,
    ha_domain: config.ha_domain ?? 'ha.local',
    ha_scheme: config.ha_scheme,
    ha_tls_ca: config.ha_tls_ca,
    zigbee_integration: config.zigbee_integration ?? 'zigbee2mqtt',
    log_verbosity: config.log_verbosity_override ?? 3,
    ...runtime.contextGlobals,
  });

  vm.runInContext(source, context, { filename: 'ha_watchdog.js' });

  return context;
}

module.exports = {
  loadHaWatchdog,
};
