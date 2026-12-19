# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando a infraestrutura validada pela integração configurada esta disponivel
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando a infraestrutura validada pelo script fica offline.

## Agente especializado Shelly

O repositorio inclui instrucoes de agente em `AGENTS.md`, aplicaveis a tarefas
de desenvolvimento neste projeto. Estao focadas em Shelly Script Gen2+, no
runtime mJS/Espruino documentado pela Shelly e nas protecoes especificas deste
watchdog. As referencias tecnicas usadas pelo agente apontam para a
documentacao e para os exemplos oficiais da Shelly.

## Integrações suportadas

- `ZIGBEE_INTEGRATION=zigbee2mqtt` (predefinição): valida Home Assistant e a entidade de ligação do bridge Zigbee2MQTT.
- `ZIGBEE_INTEGRATION=zha`: valida apenas se a API autenticada do Home Assistant confirma que está activa. Neste modo assume-se que o ZHA está operacional enquanto o HA estiver online; uma falha isolada do coordenador ZHA não activa o fallback.

O mesmo `shelly_scripts/ha_watchdog.js` é usado nos dois modos. Para fazer deploy num setup ZHA:

```bash
ZIGBEE_INTEGRATION=zha make deploy
```

## Fecho de persiana após o pôr do sol

O ficheiro `shelly_scripts/fechar_persiana_apos_por_do_sol.js` fecha a persiana
uma hora depois do pôr do sol, mas apenas quando ainda não está fechada nem a
fechar. Configura `cover_id` caso a persiana não use a instância `0`.

Antes de o activar, configura a localização, o fuso horário e a hora correta no
Shelly. O agendamento usa a expressão local `@sunset+1h`, pelo que se adapta ao
longo do ano e à hora de verão. O controlo deve estar no perfil `cover`; a
calibração é recomendada para que o dispositivo reporte a posição corretamente.

## Testes no Codex Cloud e em ambiente local

Os testes usam Make, Node.js e Python 3. No Codex Cloud foram validados com Node.js 24 e Python 3.12. Na raiz do repositório, executa

```sh
make test
```

O comando testa o watchdog no simulador e a CLI em Python. Usa apenas as bibliotecas incluídas no Node.js e no Python. Dispensa instalação de pacotes, ficheiro `.env`, acesso à rede e equipamento físico.

Para correr cada conjunto em separado, usa `make test-js` ou `make test-python`. Consulta [TESTES.md](TESTES.md) para os cenários e limites do simulador.

## Deploy e testes assistidos em Shelly real

O fluxo de hardware passa agora pelo `Makefile`:

```bash
make help
make deploy
make deploy test
```

O alvo `deploy` carrega para o Shelly uma copia de teste do script com nome remoto `TEST-<basename>`, sem reescrever o ficheiro do repositorio. Quando `test` e chamado no contexto de `make deploy test`, abre uma CLI assistida para o developer validar os passos fisicos no dispositivo real.

Variaveis esperadas no ambiente:

- `SHELLY_HOST`
- `SHELLY_USER` (opcional)
- `SHELLY_PASSWORD` (opcional)
- `HA_DOMAIN`
- `HA_PORT`
- `HA_TOKEN`
- `ZIGBEE_INTEGRATION` (`zigbee2mqtt` por predefinição; usar `zha` para ZHA)

Tambem podes guardar estas variaveis num ficheiro `.env` na raiz do repositorio, ou noutro caminho via `ENV_FILE=/caminho/ficheiro.env`.

Exemplo:

```bash
.env
SHELLY_HOST=192.168.1.50
HA_DOMAIN=homeassistant.local
HA_PORT=8123
HA_TOKEN=xxxxx
ZIGBEE_INTEGRATION=zigbee2mqtt
```

Se o Shelly tiver autenticacao activa, acrescenta tambem:

```bash
SHELLY_USER=admin
SHELLY_PASSWORD=xxxxx
```

Depois corre:

```bash
make deploy test
```

Ou, para um ficheiro diferente:

```bash
ENV_FILE=.env.shelly make deploy test
```

O fluxo normal de `make deploy test` nao faz sequencias automaticas de cortes repetidos no relay, para reduzir o risco de factory reset da lampada Zigbee.

## Deploy de producao

Para carregar um script completo sem depender do copy-paste da Web UI:

```bash
make deploy-prod SCRIPT=shelly_scripts/ha_watchdog.js SHELLY_IP=192.168.1.50
```

Para ZHA, mantém o mesmo ficheiro e muda apenas a configuração:

```bash
make deploy-prod SCRIPT=shelly_scripts/ha_watchdog.js SHELLY_IP=192.168.1.50 ZIGBEE_INTEGRATION=zha
```

Por defeito, o nome remoto e o nome do ficheiro sem extensao e o script fica
configurado para arrancar automaticamente no boot do Shelly. Se ja existir um
script remoto com o mesmo nome a correr, o comando pede confirmacao antes de o
substituir.

Para arrancar agora mas nao activar o arranque automatico no boot:

```bash
make deploy-prod SCRIPT=shelly_scripts/ha_watchdog.js SHELLY_IP=192.168.1.50 NO_START_ON_BOOT=1
```

Para automatizar uma substituicao sem pergunta interactiva, usa apenas quando
tiveres a certeza do alvo:

```bash
make deploy-prod SCRIPT=shelly_scripts/ha_watchdog.js SHELLY_IP=192.168.1.50 ASSUME_YES=1
```

Tambem podes definir `SHELLY_HOST` no `.env` e omitir `SHELLY_IP`.

Se for preciso estudar esse limite, existe um fluxo separado e assistido:

```bash
export ALLOW_RELAY_CHARACTERIZATION=YES
make characterize-relay-reset-window
```

Esse alvo deve ser usado apenas com uma lampada de teste dedicada.
