// Shelly Smart Switch Fallback
// O deploy injecta ha_token, ha_domain, ha_port, zigbee_integration e log_verbosity.
// ha_scheme e ha_tls_ca são opcionais (HTTP e CA integrada por omissão).

const LOG_ERROR = 1;
const LOG_INFO = 2;
const LOG_DEBUG = 3;
const MODE_UNKNOWN = "unknown";
const MODE_ONLINE = "online";
const MODE_OFFLINE = "offline";
const uses_zha = zigbee_integration === "zha";
const ha_request_scheme = typeof ha_scheme === "undefined" ? "http" : ha_scheme;
const ha_request_tls_ca = typeof ha_tls_ca === "undefined" ? "builtin" : ha_tls_ca;
const ha_uses_https = ha_request_scheme === "https";
const ha_transport_valid = (ha_request_scheme === "http" || ha_uses_https) &&
   (ha_request_tls_ca === "builtin" || (ha_uses_https && ha_request_tls_ca === "user_ca.pem"));
const ha_request = {
   method: "GET",
   url: ha_request_scheme + "://" + ha_domain + ":" + ha_port +
      (uses_zha ? "/api/" : "/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state"),
   timeout: 1,
   headers: { "Authorization": "Bearer " + ha_token }
};
if (ha_uses_https) {
   ha_request.ssl_ca = ha_request_tls_ca === "builtin" ? null : "user_ca.pem";
}

const ONLINE_INTERVAL = 300000;
const OFFLINE_INTERVAL = 30000;
const RETRY_DELAY = 2000;
const COMMAND_DELAY = 1500;
const ZIGBEE_DELAY = 3000;
const GUARD_DELAY = 251; // Inclui os primeiros 250 ms.

let online_status = 0;
let current_mode = MODE_UNKNOWN;
let check_timer = null;
let check_phase = "idle";
let startup_sync_pending = true;
let is_processing = false;
let command_state = null;
let pending_state = null;
let last_processed_state = null;
let guarded_input_state = null;
let zigbee_initializing = false;

function logMessage(level, message) {
   if (level > log_verbosity) return;
   if (typeof print === "function") {
      print(message);
   } else if (typeof console !== "undefined" && typeof console.log === "function") {
      console.log(message);
   }
}

function logRpcFailure(method, error_code, error_message) {
   if (log_verbosity < LOG_ERROR) return;
   logMessage(LOG_ERROR, "Falha em " + method + ": " +
      error_code + (error_message ? " (" + error_message + ")" : ""));
}

function detectCurrentModeFromConfig() {
   const config = Shelly.getComponentConfig("switch", 0);
   if (config && config.in_mode === "detached") return MODE_ONLINE;
   if (config && config.in_mode === "flip") return MODE_OFFLINE;
   return MODE_UNKNOWN;
}

function getSwitchOutput() {
   const status = Shelly.getComponentStatus("switch", 0);
   if (status && typeof status.output === "boolean") return status.output;
   return null;
}

function applySwitchOutput(output, callback) {
   Shelly.call("Switch.Set", { id: 0, on: output }, function(result, error_code, error_message) {
      if (error_code !== 0) logRpcFailure("Switch.Set", error_code, error_message);
      callback(error_code === 0);
   });
}

function setMode(mode, callback) {
   if (current_mode === mode) {
      callback(true);
      return;
   }

   const online = mode === MODE_ONLINE;
   logMessage(LOG_INFO, online ? "A aplicar modo fisico ONLINE: detached" : "A aplicar modo fisico OFFLINE: flip");
   Shelly.call("Switch.SetConfig", {
      id: 0,
      config: { in_mode: online ? "detached" : "flip", initial_state: online ? "on" : "off" }
   }, function(result, error_code, error_message) {
      if (error_code !== 0) {
         logRpcFailure("Switch.SetConfig", error_code, error_message);
         callback(false);
         return;
      }
      current_mode = mode;
      callback(true);
   });
}

function endSafetyWindow() {
   zigbee_initializing = false;
   logMessage(LOG_INFO, "Bloqueio de seguranca terminado");
}

function startModeWindow(state, offline) {
   if (offline) {
      zigbee_initializing = true;
      logMessage(LOG_INFO, "Primeira vez em modo offline - bloqueando 3s por seguranca");
   }
   if (state === null) {
      if (offline) Timer.set(ZIGBEE_DELAY, false, endSafetyWindow);
      return;
   }

   guarded_input_state = state;
   // A guarda e a janela Zigbee usam o mesmo temporizador em sequência.
   Timer.set(GUARD_DELAY, false, function() {
      guarded_input_state = null;
      if (offline) Timer.set(ZIGBEE_DELAY - GUARD_DELAY, false, endSafetyWindow);
   });
}

function applyOfflineCommand(callback) {
   if (current_mode === MODE_OFFLINE) {
      callback(true);
      return;
   }
   const output = getSwitchOutput();

   setMode(MODE_OFFLINE, function(success) {
      if (!success) {
         callback(false);
         return;
      }

      // O primeiro accionamento pediria uma inversão. O estado mais recente
      // permite saber se os accionamentos seguintes a anularam enquanto em detached.
      const first_state = command_state;
      if (pending_state !== null) {
         command_state = pending_state;
         pending_state = null;
      }
      startModeWindow(command_state, true);

      if (first_state === null) {
         callback(true);
      } else if (output === null) {
         logMessage(LOG_INFO, "Mantendo fallback local sem reaplicar o clique inicial");
         callback(true);
      } else {
         const target = command_state === first_state ? !output : output;
         // O relé já pode ter reagido em flip antes de chegar a confirmação da escrita.
         if (getSwitchOutput() === target) {
            callback(true);
         } else {
            applySwitchOutput(target, callback);
         }
      }
   });
}

function applyOnlineCommand(state, callback) {
   if (current_mode === MODE_ONLINE) {
      logMessage(LOG_DEBUG, "Modo online: controlo via Home Assistant. Estado do relé não alterado.");
      callback(true);
      return;
   }
   const recovering = current_mode === MODE_OFFLINE;
   setMode(MODE_ONLINE, function(success) {
      if (success && recovering) {
         startModeWindow(state, false);
         logMessage(LOG_INFO, "Recuperacao por clique apos fallback - preservo o estado atual da carga");
      }
      callback(success);
   });
}

function endCommandWindow() {
   is_processing = false;
   const next_state = pending_state;
   pending_state = null;
   if (next_state !== null && next_state !== last_processed_state) {
      logMessage(LOG_DEBUG, "Processando comando pendente");
      processCommand(next_state);
   } else {
      logMessage(LOG_DEBUG, "COMANDO CONCLUIDO - Sistema pronto");
   }
}

function finishCommandCycle(success) {
   if (success) {
      last_processed_state = command_state;
   } else {
      logMessage(LOG_INFO, "Comando nao confirmado - estado interno mantido");
   }
   command_state = null;
   scheduleCheck();
   Timer.set(COMMAND_DELAY, false, endCommandWindow);
}

function runScheduledCheck() {
   check_timer = null;
   do_online_check();
}

function scheduleCheck() {
   check_phase = "idle";
   const interval = online_status === 1 ? ONLINE_INTERVAL : OFFLINE_INTERVAL;
   check_timer = Timer.set(interval, false, runScheduledCheck);
}

function logCommandConnectivity() {
   logMessage(LOG_INFO, online_status === 1 ?
      "Verificacao de conectividade concluida: ONLINE" : "Verificacao de conectividade concluida: OFFLINE");
}

function finishStartup(success) {
   if (command_state === null) {
      scheduleCheck();
   } else {
      logCommandConnectivity();
      finishCommandCycle(success);
   }
}

function finishOnlineCheck() {
   if (startup_sync_pending) {
      startup_sync_pending = false;
      check_phase = "startup";
      if (online_status === 0) {
         applyOfflineCommand(finishStartup);
      } else if (current_mode === MODE_ONLINE) {
         finishStartup(true);
      } else {
         setMode(MODE_ONLINE, function(success) {
            if (success) {
               applySwitchOutput(true, finishStartup);
            } else {
               finishStartup(false);
            }
         });
      }
      return;
   }

   if (command_state === null) {
      scheduleCheck();
      return;
   }
   check_phase = "applying_mode";
   logCommandConnectivity();
   if (online_status === 1) {
      applyOnlineCommand(command_state, finishCommandCycle);
   } else {
      applyOfflineCommand(finishCommandCycle);
   }
}

function readAvailability(result) {
   try {
      const response = JSON.parse(result.body);
      return uses_zha ? response.message === "API running." : response.state === "on";
   } catch (e) {
      logMessage(LOG_ERROR, "Verificacao falhou: erro ao processar resposta JSON");
      return false;
   }
}

function processHttpResponse(result, error_code) {
   let available = false;
   if (!ha_transport_valid) {
      logMessage(LOG_ERROR, "Configuracao de protocolo ou CA do Home Assistant invalida");
   } else if (error_code === 0 && result && result.code === 200) {
      available = readAvailability(result);
   } else if (error_code === 0 && result && result.code === 401) {
      logMessage(LOG_ERROR, "Verificacao falhou: token de autenticacao invalido");
   } else {
      if (check_phase === "first" && command_state === null) {
         check_phase = "retry_wait";
         logMessage(LOG_INFO, "Verificacao inconclusiva, nova tentativa dentro de 2s");
         check_timer = Timer.set(RETRY_DELAY, false, runScheduledCheck);
         return;
      }
      if (startup_sync_pending || online_status === 1 ||
          (command_state !== null && current_mode !== MODE_OFFLINE)) {
         logRpcFailure("HTTP.Request", error_code, result && result.code ? "HTTP " + result.code : null);
      }
   }

   if (available) {
      logMessage(LOG_INFO, uses_zha ? "Home Assistant disponivel (ZHA assumido disponivel)" :
         "Conectividade validada: HA e Zigbee2MQTT disponiveis");
   }
   online_status = available ? 1 : 0;
   finishOnlineCheck();
}

function do_online_check() {
   if (check_phase !== "idle" && check_phase !== "retry_wait") return;
   if (check_timer !== null) {
      Timer.clear(check_timer);
      check_timer = null;
   }
   check_phase = check_phase === "retry_wait" ? "retry" : "first";
   if (ha_transport_valid) {
      Shelly.call("HTTP.Request", ha_request, processHttpResponse);
   } else {
      processHttpResponse(null, 0);
   }
}

function processCommand(state) {
   is_processing = true;
   command_state = state;
   logMessage(LOG_DEBUG, "Novo comando do interruptor recebido");
   do_online_check();
}

Shelly.addEventHandler(function(event) {
   if (event.component !== "input:0" || !event.info || typeof event.info.state !== "boolean") return;
   const state = event.info.state;
   if (state === guarded_input_state) {
      logMessage(LOG_DEBUG, "IGNORADO - edge de transicao ja tratado");
      return;
   }
   guarded_input_state = null;

   if (zigbee_initializing) {
      logMessage(LOG_INFO, "IGNORADO - Luz Zigbee a inicializar (aguarde)");
   } else if (is_processing) {
      pending_state = state;
      logMessage(LOG_DEBUG, "Comando em espera");
   } else if (state === last_processed_state) {
      logMessage(LOG_DEBUG, "IGNORADO - Estado duplicado");
   } else {
      processCommand(state);
   }
});

logMessage(LOG_INFO, "SMART SWITCH FALLBACK - Sistema Inicializado");
current_mode = detectCurrentModeFromConfig();
do_online_check();
