// ========================================
// SHELLY SMART SWITCH FALLBACK SYSTEM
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
let retry_count = 0;
let is_processing = false;
let pending_state = null;
let last_processed_state = null;
let zigbee_initializing = false;
let current_mode = "unknown";
const command_process_time = 1500;
const zigbee_init_time = 3000;
let check_in_flight = false;
let online_check_waiters = [];
let retry_timer = null;
let offline_mode_since = 0;
let current_check_is_interactive = false;


// ========================================
// FUNÇÃO QUE PROCESSA A RESPOSTA HTTP
// ========================================

function startOnlineCheckRequest(interactive) {
   check_in_flight = true;
   current_check_is_interactive = !!interactive;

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
   let should_retry = false;
   
   if (error_code !== 0) {
      online_status = 0;
      should_retry = true;
      print("❌ Home Assistant OFFLINE - Connection error: " + error_code);
      
   } else if (result && result.code === 200) {
      try {
         const response = JSON.parse(result.body);
         
         if (response.state === "on") {
            online_status = 1;
            print("✅ ONLINE - HA e Zigbee2MQTT conectados");
         } else {
            online_status = 0;
            print("⚠️  HA online mas Zigbee2MQTT desconectado");
         }
         
      } catch (e) {
         online_status = 0;
         print("❌ Erro ao processar resposta JSON");
      }
      
   } else if (result && result.code === 401) {
      online_status = 0;
      print("❌ Token de autenticacao invalido");
      
   } else {
      online_status = 0;
      should_retry = true;
      print("❌ Resposta HTTP inesperada: " + (result ? result.code : "null"));
   }
   
   // Retry logic
   if (online_status === 0 &&
       should_retry &&
       retry_count === 0 &&
       !current_check_is_interactive) {
      check_in_flight = false;
      retry_count = 1;
      print("🔄 Tentando novamente em 2s...");
      retry_timer = Timer.set(2000, false, function() {
         retry_timer = null;
         startOnlineCheckRequest(false);
      });
      return;
   }
   
   check_in_flight = false;
   retry_timer = null;
   retry_count = 0;
   current_check_is_interactive = false;
   
   if (old_status !== online_status) {
      print("🔄 Estado mudou: " + old_status + " -> " + online_status);
      updateTimer();
   }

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

   if (check_in_flight) {
      if (interactive) {
         current_check_is_interactive = true;
      }
      return;
   }

   if (retry_timer !== null) {
      if (interactive) {
         Timer.clear(retry_timer);
         retry_timer = null;
         startOnlineCheckRequest(true);
      }
      return;
   }

   startOnlineCheckRequest(interactive);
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
   
   print("⏰ Timer atualizado: verificar a cada " + interval + "s");
}

function setOfflineModeIfNeeded() {
   if (current_mode === "offline") {
      return false;
   }

   print("⚙️  Configurando modo OFFLINE (flip - controlo direto)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "flip",
         "initial_state": "off"
      }
   });

   print("📍 Primeira vez em modo offline - bloqueando " +
         (zigbee_init_time/1000) + "s por seguranca");
   print("   (luz pode estar ligada e Zigbee a inicializar)");
   zigbee_initializing = true;
   offline_mode_since = Date.now();

   Timer.set(zigbee_init_time, false, function() {
      zigbee_initializing = false;
      print("✅ Bloqueio de seguranca terminado - pronto para comandos");
   });

   current_mode = "offline";
   return true;
}

function setOnlineModeIfNeeded() {
   if (current_mode === "online") {
      return false;
   }

   print("⚙️  Configurando modo ONLINE (detached - HA controla)");

   Shelly.call("Switch.SetConfig", {
      'id': 0,
      config: {
         "in_mode": "detached",
         "initial_state": "on"
      }
   });

   current_mode = "online";
   offline_mode_since = 0;
   return true;
}


// ========================================
// FUNÇÃO QUE PROCESSA UM COMANDO
// ========================================

function processCommand(state) {
   is_processing = true;
   
   print("▶️  NOVO COMANDO DO INTERRUPTOR");
   
   do_online_check(function() {
      
      print("📡 Verificacao concluida - Estado: " + (online_status === 1 ? "ONLINE" : "OFFLINE"));
      
      if (online_status === 0) {
         // MODO OFFLINE
         if (setOfflineModeIfNeeded()) {
            print("💡 Reaplicando o toggle local do clique inicial");
            Shelly.call("Switch.Toggle", {'id': 0});
         }
         
      } else {
         // MODO ONLINE
         const coming_from_offline = current_mode === "offline";
         setOnlineModeIfNeeded();

         if (!coming_from_offline) {
            Shelly.call("Switch.Set", {'id': 0, "on": true});
         } else {
            print("💡 Recuperacao por clique apos fallback - preservo o estado atual da carga");
         }
      }
      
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
   }, true);
}


// ========================================
// EVENT HANDLER DO INTERRUPTOR
// ========================================

Shelly.addEventHandler(function(e) {
   if (e.component === "input:0") {
      
      const current_state = e.info.state;
      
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
