// ========================================
// CONFIGURAÇÃO INICIAL
// ========================================

// Definir no dispositivo antes de arrancar o script:
// const ha_token = "colocar_token_aqui";
// const ha_port = 8123;
// const ha_domain = "homeassistant.local";
// const ha_scheme = "http"; // opcional: "http" ou "https"
// const ha_tls_ca = "builtin"; // opcional em HTTPS: "builtin" ou "user_ca.pem"
// const zigbee_integration = "zigbee2mqtt"; // "zigbee2mqtt" ou "zha"
// const log_verbosity = 3; // 0=off, 1=error, 2=info, 3=debug


// ========================================
// SHELLY SMART SWITCH FALLBACK SYSTEM
// v5.0
// ========================================
// 
// OBJETIVO:
// Este script permite que um interruptor físico controle uma luz inteligente
// Zigbee de forma híbrida:
// 
// - MODO ONLINE (HA disponível):
//   └─ Interruptor envia eventos para o Home Assistant
//   └─ HA executa automações (permite lógica complexa, ajustes de brilho, etc)
//   └─ Luz permanece sempre alimentada
// 
// - MODO OFFLINE (HA indisponível):
//   └─ Interruptor corta/restaura alimentação física diretamente
//   └─ Luz funciona como lâmpada tradicional
//   └─ Garante controlo sempre funcional mesmo sem rede/servidor
// 
// FUNCIONAMENTO:
// 1. Verifica a infraestrutura configurada a cada 5 minutos (online) ou 30s (offline)
// 2. Ao pressionar interruptor, verifica estado imediatamente
// 3. Em checks de fundo, se falhar 1x faz retry após 2s (evita falsos positivos)
//    Em checks disparados por clique, privilegia resposta rápida ao utilizador
// 4. Muda automaticamente entre modo online/offline conforme disponibilidade
// 5. Throttling inteligente: processa sempre o último estado desejado
// 6. Gestão especial para inicialização Zigbee (~1.5-2s após restauro de alimentação)
//
// ========================================

const LOG_OFF = 0;
const LOG_ERROR = 1;
const LOG_INFO = 2;
const LOG_DEBUG = 3;
const MODE_UNKNOWN = "unknown";
const MODE_ONLINE = "online";
const MODE_OFFLINE = "offline";
const ZIGBEE_INTEGRATION_ZHA = "zha";
const uses_zha = zigbee_integration === ZIGBEE_INTEGRATION_ZHA;
const ha_request_scheme = typeof ha_scheme === "undefined" ? "http" : ha_scheme;
const ha_request_tls_ca = typeof ha_tls_ca === "undefined" ? "builtin" : ha_tls_ca;
const ha_uses_https = ha_request_scheme === "https";
const ha_transport_valid = (ha_request_scheme === "http" || ha_uses_https) &&
   (ha_request_tls_ca === "builtin" || (ha_uses_https && ha_request_tls_ca === "user_ca.pem"));
const ha_url = ha_request_scheme + "://" + ha_domain + ":" + ha_port +
   (uses_zha ? "/api/" : "/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state");
let online_status = 0;
const http_timeout = 1;
const check_interval = 5 * 60;
const offline_check_interval = 30;
let atimer = null;
let is_processing = false;
let pending_state = null;
let last_processed_state = null;
let zigbee_initializing = false;
let current_mode = MODE_UNKNOWN;
const command_process_time = 1500;
const zigbee_init_time = 3000;
const mode_change_guard_time = 250;
let check_in_flight = false;
let online_check_waiters = [];
let retry_timer = null;
let current_check_context = null;
let guarded_input_state = null;
let guarded_input_until = 0;
let startup_sync_pending = true;
let startup_mode_probe_pending = true;
let startup_connectivity_probe_pending = true;

function logMessage(level, message) {
   if (level > log_verbosity) {
      return;
   }

   if (typeof print === "function") {
      print(message);
      return;
   }

   if (typeof console !== "undefined" && typeof console.log === "function") {
      console.log(message);
   }
}


// ========================================
// FUNÇÃO QUE PROCESSA A RESPOSTA HTTP
// ========================================

function ensureCheckContext() {
   if (!current_check_context) {
      current_check_context = {
         interactive: false,
         retry_count: 0
      };
   }

   return current_check_context;
}

function describeConnectivityStatus(status) {
   return status === 1 ? "ONLINE" : "OFFLINE";
}

function startOnlineCheckRequest() {
   check_in_flight = true;
   ensureCheckContext();

   if (!ha_transport_valid) {
      processHttpResponse(null, 0);
      return;
   }

   const request = {
      method: "GET",
      url: ha_url,
      timeout: http_timeout,
      headers: {
         "Authorization": "Bearer " + ha_token
      }
   };
   if (ha_uses_https) {
      request.ssl_ca = ha_request_tls_ca === "builtin" ? null : "user_ca.pem";
   }
   Shelly.call("HTTP.Request", request, processHttpResponse);
}

function processHttpResponse(result, error_code, error) {
   const old_status = online_status;
   const check_context = ensureCheckContext();
   let should_retry = false;
   
   if (!ha_transport_valid) {
      online_status = 0;
      logMessage(LOG_ERROR, "❌ Configuração de protocolo ou CA do Home Assistant inválida");

   } else if (error_code !== 0) {
      online_status = 0;
      should_retry = true;
      logMessage(LOG_ERROR, "❌ Verificacao falhou: Home Assistant indisponivel (erro de ligacao: " + error_code + ")");
      
   } else if (result && result.code === 200) {
      try {
         const response = JSON.parse(result.body);
         
         const connectivity_available = uses_zha ?
            response.message === "API running." :
            response.state === "on";

         if (connectivity_available) {
            online_status = 1;
            logMessage(LOG_INFO, uses_zha ?
               "✅ Conectividade validada: Home Assistant disponivel (ZHA assumido disponivel)" :
               "✅ Conectividade validada: HA e Zigbee2MQTT disponiveis");
         } else {
            online_status = 0;
            logMessage(LOG_INFO, uses_zha ?
               "⚠️  Verificacao concluida: resposta da API do Home Assistant nao reconhecida" :
               "⚠️  Verificacao concluida: HA disponivel, Zigbee2MQTT indisponivel");
         }
         
      } catch (e) {
         online_status = 0;
         logMessage(LOG_ERROR, "❌ Verificacao falhou: erro ao processar resposta JSON");
      }
      
   } else if (result && result.code === 401) {
      online_status = 0;
      logMessage(LOG_ERROR, "❌ Verificacao falhou: token de autenticacao invalido");
      
   } else {
      online_status = 0;
      should_retry = true;
      logMessage(LOG_ERROR, "❌ Verificacao falhou: resposta HTTP inesperada (codigo: " + (result ? result.code : "null") + ")");
   }
   
   // Retry logic
   if (online_status === 0 &&
       should_retry &&
       check_context.retry_count === 0 &&
       !check_context.interactive) {
      check_in_flight = false;
      check_context.retry_count = 1;
      logMessage(LOG_INFO, "🔄 Verificacao inconclusiva, nova tentativa dentro de 2s");
      retry_timer = Timer.set(2000, false, function() {
         retry_timer = null;
         startOnlineCheckRequest();
      });
      return;
   }
   
   check_in_flight = false;
   retry_timer = null;
   current_check_context = null;
   startup_connectivity_probe_pending = false;
   
   if (old_status !== online_status) {
      logMessage(LOG_INFO, "🔄 Conectividade alterada: " +
                 describeConnectivityStatus(old_status) + " -> " +
                 describeConnectivityStatus(online_status));
      updateTimer();
   }

   reconcileStartupModeIfNeeded();

   if (online_check_waiters.length > 0) {
      const waiters = online_check_waiters;
      online_check_waiters = [];

      for (let i = 0; i < waiters.length; i++) {
         waiters[i]();
      }
   }
}


// ========================================
// FUNÇÃO QUE FAZ A VERIFICAÇÃO ONLINE
// ========================================

function do_online_check(callback, interactive){
   if (callback) {
      online_check_waiters.push(callback);
   }

   if (interactive) {
      ensureCheckContext().interactive = true;
   }

   if (check_in_flight) {
      return;
   }

   if (retry_timer !== null) {
      if (current_check_context && current_check_context.interactive) {
         Timer.clear(retry_timer);
         retry_timer = null;
         startOnlineCheckRequest();
      }
      return;
   }

   startOnlineCheckRequest();
}


// ========================================
// FUNÇÃO QUE ATUALIZA O TIMER
// ========================================

function updateTimer() {
   if (atimer) {
      Timer.clear(atimer);
   }
   
   const interval = (online_status === 1) ? check_interval : offline_check_interval;
   atimer = Timer.set(1000 * interval, true, do_online_check);
   
   logMessage(LOG_INFO, "⏰ Agendamento ajustado para modo " +
              describeConnectivityStatus(online_status) +
              ": nova verificacao em " + interval + "s");
}

function armModeChangeGuard(state) {
   guarded_input_state = state;
   guarded_input_until = Date.now() + mode_change_guard_time;
}

function beginOfflineSafetyWindow() {
   logMessage(LOG_INFO, "📍 Primeira vez em modo offline - bloqueando " +
              (zigbee_init_time/1000) + "s por seguranca");
   logMessage(LOG_INFO, "   (luz pode estar ligada e Zigbee a inicializar)");
   zigbee_initializing = true;

   Timer.set(zigbee_init_time, false, function() {
      zigbee_initializing = false;
      logMessage(LOG_INFO, "✅ Bloqueio de seguranca terminado - pronto para comandos");
   });
}

function getSwitchOutput(callback) {
   Shelly.call("Switch.GetStatus", {'id': 0}, function(result, error_code, error) {
      if (error_code !== 0 || !result || typeof result.output === "undefined") {
         logMessage(LOG_INFO, "⚠️  Nao foi possivel ler o estado atual da carga");
         callback(null);
         return;
      }

      callback(!!result.output);
   });
}

function logRpcFailure(method, error_code, error_message) {
   logMessage(LOG_ERROR, "❌ Falha em " + method + ": " +
              error_code + (error_message ? " (" + error_message + ")" : ""));
}

function detectCurrentModeFromConfig(callback) {
   Shelly.call("Switch.GetConfig", {'id': 0}, function(result, error_code, error_message) {
      if (error_code !== 0 || !result || !result.in_mode) {
         logMessage(LOG_INFO, "⚠️  Arranque: sem leitura valida de Switch.GetConfig, mantenho reconciliacao por escrita");
         callback(MODE_UNKNOWN);
         return;
      }

      if (result.in_mode === "detached") {
         callback(MODE_ONLINE);
         return;
      }

      if (result.in_mode === "flip") {
         callback(MODE_OFFLINE);
         return;
      }

      logMessage(LOG_INFO, "⚠️  Arranque: in_mode atual nao reconhecido (" + result.in_mode + ")");
      callback(MODE_UNKNOWN);
   });
}

function applySwitchOutput(target_output, callback) {
   logMessage(LOG_INFO, "💡 Aplicando estado local do clique inicial: " + (target_output ? "ON" : "OFF"));
   Shelly.call("Switch.Set", {
      'id': 0,
      'on': target_output
   }, function(result, error_code, error_message) {
      if (error_code !== 0) {
         logRpcFailure("Switch.Set", error_code, error_message);
         callback(false);
         return;
      }

      callback(true);
   });
}

function setOfflineModeIfNeeded(callback) {
   if (current_mode === MODE_OFFLINE) {
      callback(true, false);
      return;
   }

   logMessage(LOG_INFO, "⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "flip",
         "initial_state": "off"
      }
   }, function(result, error_code, error_message) {
      if (error_code !== 0) {
         logRpcFailure("Switch.SetConfig", error_code, error_message);
         callback(false, false);
         return;
      }

      beginOfflineSafetyWindow();
      current_mode = MODE_OFFLINE;
      callback(true, true);
   });
}

function setOnlineModeIfNeeded(callback) {
   if (current_mode === MODE_ONLINE) {
      callback(true, false);
      return;
   }

   logMessage(LOG_INFO, "⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "detached",
         "initial_state": "on"
      }
   }, function(result, error_code, error_message) {
      if (error_code !== 0) {
         logRpcFailure("Switch.SetConfig", error_code, error_message);
         callback(false, false);
         return;
      }

      current_mode = MODE_ONLINE;
      callback(true, true);
   });
}

function finishCommandCycle(state, command_succeeded) {
   if (command_succeeded) {
      last_processed_state = state;
   } else {
      logMessage(LOG_INFO, "⚠️  Comando nao confirmado - estado interno mantido");
   }
   
   Timer.set(command_process_time, false, function() {
      is_processing = false;
      
      if (pending_state !== null && pending_state !== last_processed_state) {
         logMessage(LOG_DEBUG, "--------------------------------------------------------------");
         logMessage(LOG_DEBUG, "🔄 Processando comando pendente");
         logMessage(LOG_DEBUG, "--------------------------------------------------------------");
         const state_to_process = pending_state;
         pending_state = null;
         processCommand(state_to_process);
      } else {
         pending_state = null;
         logMessage(LOG_DEBUG, "✅ COMANDO CONCLUIDO - Sistema pronto");
         logMessage(LOG_DEBUG, "==============================================================");
         logMessage(LOG_DEBUG, "");
      }
   });
}

function reconcileStartupModeIfNeeded() {
   if (!startup_sync_pending ||
       startup_mode_probe_pending ||
       startup_connectivity_probe_pending) {
      return;
   }

   startup_sync_pending = false;

   if (online_status === 1) {
      if (current_mode === MODE_ONLINE) {
         return;
      }

      logMessage(LOG_INFO, "🔧 Arranque: a alinhar modo fisico com estado ONLINE");
      setOnlineModeIfNeeded(function(success) {
         if (!success) {
            return;
         }

         applySwitchOutput(true, function() {});
      });
      return;
   }

   if (current_mode === MODE_OFFLINE) {
      return;
   }

   logMessage(LOG_INFO, "🔧 Arranque: a alinhar modo fisico com estado OFFLINE");
   setOfflineModeIfNeeded(function() {});
}

function applyOfflineCommand(state, callback) {
   if (current_mode === MODE_OFFLINE) {
      callback(true);
      return;
   }

   getSwitchOutput(function(current_output) {
      setOfflineModeIfNeeded(function(success, changed_mode) {
         if (!success) {
            callback(false);
            return;
         }

         if (!changed_mode) {
            callback(true);
            return;
         }

         armModeChangeGuard(state);

         if (current_output === null) {
            logMessage(LOG_INFO, "⚠️  Mantendo fallback local sem reaplicar o clique inicial");
            callback(true);
            return;
         }

         applySwitchOutput(!current_output, callback);
      });
   });
}

function applyOnlineCommand(state, callback) {
   const coming_from_offline = current_mode === MODE_OFFLINE;

   setOnlineModeIfNeeded(function(success, changed_mode) {
      if (!success) {
         callback(false);
         return;
      }

      if (coming_from_offline) {
         if (changed_mode) {
            armModeChangeGuard(state);
         }
         logMessage(LOG_INFO, "💡 Recuperacao por clique apos fallback - preservo o estado atual da carga");
         callback(true);
         return;
      }

      if (changed_mode) {
         callback(true);
         return;
      }

      logMessage(LOG_DEBUG, "💡 Modo online: controlo via Home Assistant. Estado do relé não alterado.");
      callback(true);
   });
}


// ========================================
// FUNÇÃO QUE PROCESSA UM COMANDO
// ========================================

function processCommand(state) {
   is_processing = true;
   
   logMessage(LOG_DEBUG, "▶️  Novo comando do interruptor recebido");
   
   do_online_check(function() {
      
      logMessage(LOG_INFO, "📡 Verificacao de conectividade concluida: " + (online_status === 1 ? "ONLINE" : "OFFLINE"));
      
      if (online_status === 0) {
         applyOfflineCommand(state, function(command_succeeded) {
            finishCommandCycle(state, command_succeeded);
         });
      } else {
         applyOnlineCommand(state, function(command_succeeded) {
            finishCommandCycle(state, command_succeeded);
         });
      }
   }, true);
}


// ========================================
// EVENT HANDLER DO INTERRUPTOR
// ========================================

Shelly.addEventHandler(function(e) {
   if (e.component === "input:0") {
      if (!e.info || typeof e.info.state !== "boolean") {
         return;
      }

      const current_state = e.info.state;
      const now = Date.now();

      if (guarded_input_until !== 0 && now > guarded_input_until) {
         guarded_input_state = null;
         guarded_input_until = 0;
      }
      
      if (guarded_input_state !== null &&
          current_state === guarded_input_state &&
          now <= guarded_input_until) {
         logMessage(LOG_DEBUG, "🛡️  IGNORADO - edge de transicao ja tratado");
         return;
      }
      
      if (zigbee_initializing) {
         logMessage(LOG_INFO, "⏳ IGNORADO - Luz Zigbee a inicializar (aguarde)");
         return;
      }
      
      if (is_processing) {
         pending_state = current_state;
         logMessage(LOG_DEBUG, "📝 Comando em espera: " + (current_state ? "ON" : "OFF"));
         return;
      }
      
      if (current_state === last_processed_state) {
         logMessage(LOG_DEBUG, "🔁 IGNORADO - Estado duplicado");
         return;
      }
      
      processCommand(current_state);
   }
});


// ========================================
// INICIALIZAÇÃO
// ========================================

logMessage(LOG_INFO, "🚀 SMART SWITCH FALLBACK - Sistema Inicializado");
logMessage(LOG_INFO, "==============================================================");

detectCurrentModeFromConfig(function(detected_mode) {
   current_mode = detected_mode;
   startup_mode_probe_pending = false;
   reconcileStartupModeIfNeeded();
});

do_online_check();
updateTimer();
