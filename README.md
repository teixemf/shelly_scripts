# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando a infraestrutura validada pela integração configurada esta disponivel
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando a infraestrutura validada pelo script fica offline.

O watchdog só trata eventos de `input:0` com `state` booleano como acções do interruptor.
Nas mudanças de modo provocadas por cliques, um temporizador relativo protege contra eventos duplicados até aos 250 ms, mesmo que a hora do Shelly seja acertada.
Ao activar `flip`, compara o primeiro e o último estado do interruptor recebidos durante a transição. Dois accionamentos anulam-se. Se a leitura inicial do relé não devolver um booleano, activa o controlo local e deixa a saída como está.

Ao regressar a `detached` por clique, o watchdog preserva a saída do relé. Se esse clique cortar a alimentação, a lâmpada fica inacessível a comandos Zigbee até voltar a ser alimentada. [Avaliação da recuperação](TESTES.md#alimentação-da-lâmpada-ao-regressar-a-detached)

No arranque, o watchdog lê o modo do relé diretamente no Shelly. Grava a configuração se o modo for desconhecido ou estiver desalinhado com a primeira verificação de conectividade.
Os cliques recebidos nesse intervalo partilham a verificação. Se o arranque activar `flip`, o script também aplica o efeito dos accionamentos recebidos em `detached`.

Depois de cada verificação concluída, a próxima é marcada para 5 minutos se estiver online ou 30 segundos se estiver offline. Uma falha de ligação em segundo plano tem uma nova tentativa passados 2 segundos. Um accionamento partilha o pedido que já estiver em curso ou antecipa a tentativa agendada. Depois do arranque, as verificações em segundo plano apenas actualizam a disponibilidade. O modo físico continua a mudar por accionamento do interruptor.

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
- `HA_SCHEME` (`http` por omissão; `https` para activar TLS entre o Shelly e o Home Assistant)
- `HA_TLS_CA` (`builtin` por omissão; `user_ca.pem` para usar a CA privada instalada no Shelly)
- `ZIGBEE_INTEGRATION` (`zigbee2mqtt` por predefinição; usar `zha` para ZHA)
- `HA_LOG_VERBOSITY` (0 desligado, 1 erros, 2 informação, 3 depuração). Por omissão, o deploy de produção usa 1 e o de teste usa 3. A opção `--log-verbosity` do CLI tem precedência.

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

### HTTPS para o Home Assistant

Para um servidor com certificado emitido por uma CA da lista integrada no Shelly, define no `.env`:

```dotenv
HA_SCHEME=https
HA_DOMAIN=ha.exemplo.net
HA_PORT=443
```

Usa o nome que consta no certificado e a porta HTTPS efectiva do Home Assistant ou do proxy inverso. O endpoint da API deve responder directamente por HTTPS, sem redireccionamentos. Para uma CA privada, instala no Shelly o certificado PEM da CA com [`Shelly.PutUserCA`](https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Shelly/#shellyputuserca) e acrescenta `HA_TLS_CA=user_ca.pem`.

Os comandos `deploy` e `deploy-prod` de `scripts/shelly_cli.py` também aceitam `--ha-scheme` e `--ha-tls-ca`, que prevalecem sobre o `.env`. Se a verificação TLS falhar, o watchdog trata o Home Assistant como indisponível e aplica o controlo local conforme o fluxo de fallback. As novas tentativas usam o mesmo URL HTTPS. Consulta o [cenário MAN-09](TESTES_MANUAIS.md#man-09--validação-tls-e-latência-do-primeiro-clique) para validar a configuração no Shelly.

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

O deploy de produção omite os comentários iniciais do watchdog e conserva o restante código legível. Ambos os modos de deploy apresentam `mem_used`, `mem_peak` e `mem_free` no arranque quando o firmware os disponibiliza. Para recolher logs detalhados em produção, usa `HA_LOG_VERBOSITY=3`.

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

## Dev Container

Este repositorio inclui configuracao em `.devcontainer/devcontainer.json` para abrir o projeto num container com Node 22, `git` e `ripgrep`.
