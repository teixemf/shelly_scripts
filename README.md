# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando Home Assistant e Zigbee2MQTT estao disponiveis
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando HA ou Zigbee2MQTT ficam offline.

## Como correr os testes

Para detalhes completos sobre estrategia, matriz e validacao em hardware, consulta o documento `TESTES.md`.

A forma mais simples de os correr e com:

```bash
make test
```

Esse alvo corre sempre a suite local: tenta primeiro usar um Node local compativel com `node --test`; se nao existir, ou se a versao for insuficiente, faz fallback automatico para Docker com Node 22

Os runners incluidos usam o reporter `spec` com `FORCE_COLOR=1`, para que o output destaque melhor testes passados e falhados, incluindo quando corres a suite em Docker.

## Deploy e testes assistidos em Shelly real

O fluxo de hardware passa agora pelo `Makefile`:

```bash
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

Tambem podes guardar estas variaveis num ficheiro `.env` na raiz do repositorio, ou noutro caminho via `ENV_FILE=/caminho/ficheiro.env`.

Exemplo:

```bash
.env
SHELLY_HOST=192.168.1.50
HA_DOMAIN=homeassistant.local
HA_PORT=8123
HA_TOKEN=xxxxx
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

Se for preciso estudar esse limite, existe um fluxo separado e assistido:

```bash
export ALLOW_RELAY_CHARACTERIZATION=YES
make characterize-relay-reset-window
```

Esse alvo deve ser usado apenas com uma lampada de teste dedicada.

## Dev Container

Este repositorio inclui configuracao em `.devcontainer/devcontainer.json` para abrir o projeto num container com Node 22, `git` e `ripgrep`.
