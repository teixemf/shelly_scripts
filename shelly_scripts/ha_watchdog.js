// ========================================
// SHELLY SMART SWITCH FALLBACK SYSTEM
// v3.0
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
// 1. Verifica estado do HA + Zigbee2MQTT a cada 5 minutos (online) ou 30s (offline)
// 2. Ao pressionar interruptor, verifica estado imediatamente
// 3. Em checks de fundo, se falhar 1x faz retry após 2s (evita falsos positivos)
//    Em checks disparados por clique, privilegia resposta rápida ao utilizador
// 4. Muda automaticamente entre modo online/offline conforme disponibilidade
// 5. Throttling inteligente: processa sempre o último estado desejado
// 6. Gestão especial para inicialização Zigbee (~1.5-2s após restauro de alimentação)
//
// ========================================


// ========================================
// CONFIGURAÇÃO INICIAL
// ========================================

// const ha_token = <HA_TOKEN>;
// const ha_port = <HA_PORT>;
// const ha_domain = <HA_DOMAIN>;

const ha_url = "http://" + ha_domain + ":" + ha_port + "/api/states/binary_sensor.zigbee2mqtt_bridge_connection_state";
let online_status = 0;
const http_timeout = 1;
const check_interval = 5 * 60;
const offline_check_interval = 30;
let atimer = null;
let is_processing = false;
let pending_state = null;
let last_processed_state = null;
let zigbee_initializing = false;
let current_mode = "unknown";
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

   Shelly.call("HTTP.Request", {
      method: "GET",
      url: ha_url,
      timeout: http_timeout,
      headers: {
         "Authorization": "Bearer " + ha_token
      }
   }, processHttpResponse);
}

function processHttpResponse(result, error_code, error) {
   const old_status = online_status;
   const check_context = ensureCheckContext();
   let should_retry = false;
   
   if (error_code !== 0) {
      online_status = 0;
      should_retry = true;
      print("❌ Verificacao falhou: Home Assistant indisponivel (erro de ligacao: " + error_code + ")");
      
   } else if (result && result.code === 200) {
      try {
         const response = JSON.parse(result.body);
         
         if (response.state === "on") {
            online_status = 1;
            print("✅ Conectividade validada: HA e Zigbee2MQTT disponiveis");
         } else {
            online_status = 0;
            print("⚠️  Verificacao concluida: HA disponivel, Zigbee2MQTT indisponivel");
         }
         
      } catch (e) {
         online_status = 0;
         print("❌ Verificacao falhou: erro ao processar resposta JSON");
      }
      
   } else if (result && result.code === 401) {
      online_status = 0;
      print("❌ Verificacao falhou: token de autenticacao invalido");
      
   } else {
      online_status = 0;
      should_retry = true;
      print("❌ Verificacao falhou: resposta HTTP inesperada (codigo: " + (result ? result.code : "null") + ")");
   }
   
   // Retry logic
   if (online_status === 0 &&
       should_retry &&
       check_context.retry_count === 0 &&
       !check_context.interactive) {
      check_in_flight = false;
      check_context.retry_count = 1;
      print("🔄 Verificacao inconclusiva, nova tentativa dentro de 2s");
      retry_timer = Timer.set(2000, false, function() {
         retry_timer = null;
         startOnlineCheckRequest();
      });
      return;
   }
   
   check_in_flight = false;
   retry_timer = null;
   current_check_context = null;
   
   if (old_status !== online_status) {
      print("🔄 Conectividade alterada: " +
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
   
   print("⏰ Agendamento ajustado para modo " +
         describeConnectivityStatus(online_status) +
         ": nova verificacao em " + interval + "s");
}

function armModeChangeGuard(state) {
   guarded_input_state = state;
   guarded_input_until = Date.now() + mode_change_guard_time;
}

function beginOfflineSafetyWindow() {
   print("📍 Primeira vez em modo offline - bloqueando " +
         (zigbee_init_time/1000) + "s por seguranca");
   print("   (luz pode estar ligada e Zigbee a inicializar)");
   zigbee_initializing = true;

   Timer.set(zigbee_init_time, false, function() {
      zigbee_initializing = false;
      print("✅ Bloqueio de seguranca terminado - pronto para comandos");
   });
}

function getSwitchOutput(callback) {
   Shelly.call("Switch.GetStatus", {'id': 0}, function(result, error_code, error) {
      if (error_code !== 0 || !result || typeof result.output === "undefined") {
         print("⚠️  Nao foi possivel ler o estado atual da carga");
         callback(null);
         return;
      }

      callback(!!result.output);
   });
}

function applySwitchOutput(target_output, callback) {
   print("💡 Aplicando estado local do clique inicial: " + (target_output ? "ON" : "OFF"));
   Shelly.call("Switch.Set", {
      'id': 0,
      'on': target_output
   }, function() {
      callback();
   });
}

function setOfflineModeIfNeeded(callback) {
   if (current_mode === "offline") {
      callback(false);
      return;
   }

   print("⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "flip",
         "initial_state": "off"
      }
   }, function() {
      beginOfflineSafetyWindow();
      current_mode = "offline";
      callback(true);
   });
}

function setOnlineModeIfNeeded(callback) {
   if (current_mode === "online") {
      callback(false);
      return;
   }

   print("⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "detached",
         "initial_state": "on"
      }
   }, function() {
      current_mode = "online";
      callback(true);
   });
}

function finishCommandCycle(state) {
   last_processed_state = state;
   
   Timer.set(command_process_time, false, function() {
      is_processing = false;
      
      if (pending_state !== null && pending_state !== last_processed_state) {
         print("--------------------------------------------------------------");
         print("🔄 Processando comando pendente");
         print("--------------------------------------------------------------");
         const state_to_process = pending_state;
         pending_state = null;
         processCommand(state_to_process);
      } else {
         pending_state = null;
         print("✅ COMANDO CONCLUIDO - Sistema pronto");
         print("==============================================================");
         print("");
      }
   });
}

function reconcileStartupModeIfNeeded() {
   if (!startup_sync_pending) {
      return;
   }

   startup_sync_pending = false;

   if (online_status === 1) {
      if (current_mode === "online") {
         return;
      }

      print("🔧 Arranque: a alinhar modo fisico com estado ONLINE");
      setOnlineModeIfNeeded(function() {
         Shelly.call("Switch.Set", {'id': 0, "on": true});
      });
      return;
   }

   if (current_mode === "offline") {
      return;
   }

   print("🔧 Arranque: a alinhar modo fisico com estado OFFLINE");
   setOfflineModeIfNeeded(function() {});
}

function applyOfflineCommand(state, callback) {
   if (current_mode === "offline") {
      callback();
      return;
   }

   getSwitchOutput(function(current_output) {
      setOfflineModeIfNeeded(function(changed_mode) {
         if (!changed_mode) {
            callback();
            return;
         }

         armModeChangeGuard(state);

         if (current_output === null) {
            print("⚠️  Mantendo fallback local sem reaplicar o clique inicial");
            callback();
            return;
         }

         applySwitchOutput(!current_output, callback);
      });
   });
}

function applyOnlineCommand(state, callback) {
   const coming_from_offline = current_mode === "offline";

   setOnlineModeIfNeeded(function(changed_mode) {
      if (coming_from_offline) {
         if (changed_mode) {
            armModeChangeGuard(state);
         }
         print("💡 Recuperacao por clique apos fallback - preservo o estado atual da carga");
         callback();
         return;
      }

      Shelly.call("Switch.Set", {'id': 0, "on": true}, function() {
         callback();
      });
   });
}


// ========================================
// FUNÇÃO QUE PROCESSA UM COMANDO
// ========================================

function processCommand(state) {
   is_processing = true;
   
   print("▶️  Novo comando do interruptor recebido");
   
   do_online_check(function() {
      
      print("📡 Verificacao de conectividade concluida: " + (online_status === 1 ? "ONLINE" : "OFFLINE"));
      
      if (online_status === 0) {
         applyOfflineCommand(state, function() {
            finishCommandCycle(state);
         });
      } else {
         applyOnlineCommand(state, function() {
            finishCommandCycle(state);
         });
      }
   }, true);
}


// ========================================
// EVENT HANDLER DO INTERRUPTOR
// ========================================

Shelly.addEventHandler(function(e) {
   if (e.component === "input:0") {
      
      const current_state = e.info.state;
      const now = Date.now();

      if (guarded_input_until !== 0 && now > guarded_input_until) {
         guarded_input_state = null;
         guarded_input_until = 0;
      }
      
      if (guarded_input_state !== null &&
          current_state === guarded_input_state &&
          now <= guarded_input_until) {
         print("🛡️  IGNORADO - edge de transicao ja tratado");
         return;
      }
      
      if (zigbee_initializing) {
         print("⏳ IGNORADO - Luz Zigbee a inicializar (aguarde)");
         return;
      }
      
      if (is_processing) {
         pending_state = current_state;
         print("📝 Comando em espera: " + (current_state ? "ON" : "OFF"));
         return;
      }
      
      if (current_state === last_processed_state) {
         print("🔁 IGNORADO - Estado duplicado");
         return;
      }
      
      processCommand(current_state);
   }
});


// ========================================
// INICIALIZAÇÃO
// ========================================

print("🚀 SMART SWITCH FALLBACK - Sistema Inicializado");
print("==============================================================");

do_online_check();
updateTimer();
