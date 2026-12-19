.NOTPARALLEL:

.PHONY: help deploy deploy-prod deploy-production test test-local test-js test-python test-remote characterize-relay-reset-window

PYTHON ?= python3
SHELLY_HELPER := scripts/shelly_cli.py
SHELLY_SCRIPT_PATH ?= shelly_scripts/ha_watchdog.js
SCRIPT ?= $(SHELLY_SCRIPT_PATH)
SHELLY_IP ?= $(SHELLY_HOST)
NO_START_ON_BOOT ?= 0
ASSUME_YES ?= 0
ZIGBEE_INTEGRATION ?=
ENV_FILE ?= .env
REMOTE_TEST_GOALS := deploy

ifeq ($(filter $(REMOTE_TEST_GOALS),$(MAKECMDGOALS)),)
TEST_MODE ?= local
else
TEST_MODE ?= remote
endif

help:
	@printf '%s\n' \
		'Uso:' \
		'  make test                         Corre os testes locais de JavaScript e Python' \
		'  make test-js                      Testa o watchdog no simulador' \
		'  make test-python                  Testa a CLI de deploy' \
		'  make deploy                       Envia uma copia de teste para o Shelly' \
		'  make deploy test                  Faz deploy e abre os testes assistidos' \
		'  make deploy-prod                  Faz o deploy de producao' \
		'  make characterize-relay-reset-window  Caracteriza o risco de reset da lampada' \
		'' \
		'Opcoes:' \
		'  ENV_FILE=<ficheiro>               Usa outro ficheiro de ambiente (default: .env)' \
		'  SHELLY_SCRIPT_PATH=<ficheiro>     Escolhe o script de teste' \
		'  SCRIPT=<ficheiro>                 Escolhe o script de producao' \
		'  SHELLY_IP=<ip>                    Define o Shelly no deploy de producao' \
		'  NO_START_ON_BOOT=1                Nao activa o script no arranque' \
		'  ASSUME_YES=1                      Substitui sem confirmacao' \
		'  ZIGBEE_INTEGRATION=<integracao>    Usa zigbee2mqtt (default) ou zha' \
		'' \
		'Script disponivel:' \
		'  shelly_scripts/ha_watchdog.js      Home Assistant + Zigbee2MQTT/ZHA' \
		'' \
		'Variaveis no .env:' \
		'  SHELLY_HOST, HA_DOMAIN, HA_PORT e HA_TOKEN' \
		'  SHELLY_USER e SHELLY_PASSWORD sao opcionais'

deploy:
	@$(PYTHON) $(SHELLY_HELPER) deploy \
		--env-file "$(ENV_FILE)" \
		--host "$${SHELLY_HOST}" \
		--user "$${SHELLY_USER}" \
		--password "$${SHELLY_PASSWORD}" \
		--script-path "$(SHELLY_SCRIPT_PATH)" \
		$(if $(strip $(ZIGBEE_INTEGRATION)),--zigbee-integration "$(ZIGBEE_INTEGRATION)",) \
		--ha-domain "$${HA_DOMAIN}" \
		--ha-port "$${HA_PORT}" \
		--ha-token "$${HA_TOKEN}"

deploy-prod:
	@$(PYTHON) $(SHELLY_HELPER) deploy-prod \
		--env-file "$(ENV_FILE)" \
		--host "$(SHELLY_IP)" \
		--user "$${SHELLY_USER}" \
		--password "$${SHELLY_PASSWORD}" \
		--script-path "$(SCRIPT)" \
		$(if $(strip $(ZIGBEE_INTEGRATION)),--zigbee-integration "$(ZIGBEE_INTEGRATION)",) \
		--ha-domain "$${HA_DOMAIN}" \
		--ha-port "$${HA_PORT}" \
		--ha-token "$${HA_TOKEN}" \
		$(if $(filter 1 true yes YES,$(NO_START_ON_BOOT)),--no-enable-on-boot,) \
		$(if $(filter 1 true yes YES,$(ASSUME_YES)),--yes,)

deploy-production: deploy-prod

ifeq ($(TEST_MODE),remote)
test: test-remote
else
test: test-local
endif

test-remote:
	@$(PYTHON) $(SHELLY_HELPER) test \
		--env-file "$(ENV_FILE)" \
		--host "$${SHELLY_HOST}" \
		--user "$${SHELLY_USER}" \
		--password "$${SHELLY_PASSWORD}" \
		--script-path "$(SHELLY_SCRIPT_PATH)"

test-local: test-js test-python

test-js:
	node --test --test-reporter=spec tests/specs/*.test.js

test-python:
	$(PYTHON) -m unittest discover -s tests/python

characterize-relay-reset-window:
	@$(PYTHON) $(SHELLY_HELPER) characterize-relay-reset-window \
		--env-file "$(ENV_FILE)" \
		--host "$${SHELLY_HOST}" \
		--user "$${SHELLY_USER}" \
		--password "$${SHELLY_PASSWORD}" \
		--script-path "$(SHELLY_SCRIPT_PATH)"
