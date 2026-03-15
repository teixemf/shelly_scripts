# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando Home Assistant e Zigbee2MQTT estao disponiveis
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando HA ou Zigbee2MQTT ficam offline.

## Estrutura de teste

Foram definidos dois niveis de validacao:

- testes locais com simulador do runtime Shelly para validar logica, temporizadores e chamadas RPC
- testes em hardware para confirmar comportamento fisico, timings reais e UX do clique

O `src/ha_watchdog.js` pode permanecer igual ao script de producao. Nos testes, ele e carregado como texto num `vm` com `Shelly`, `Timer`, `Date.now()` e `print()` simulados.

## Como correr os testes locais

Os testes foram preparados para `node --test` e usam apenas modulos built-in.

```bash
node --test test/*.test.js
```

Nota: neste ambiente nao havia `node` instalado, por isso a estrutura ficou pronta mas nao foi executada aqui.

## Usar com VS Code Dev Containers

Este repositorio inclui configuracao em [.devcontainer/devcontainer.json](/home/mtex/shelly/.devcontainer/devcontainer.json) e [.devcontainer/Dockerfile](/home/mtex/shelly/.devcontainer/Dockerfile) para abrir o projeto diretamente num container com Node 22, `git` e `ripgrep`.

Fluxo recomendado no VS Code:

1. Instalar a extensao `Dev Containers`
2. Abrir a pasta do repositorio no VS Code
3. Executar `Dev Containers: Reopen in Container`
4. Correr os testes dentro do container com `./scripts/test-node.sh`

Se preferires nao usar o VS Code, podes correr os mesmos testes num container efemero com:

```bash
./scripts/test-in-docker.sh
```

## Matriz de testes automatizaveis

| ID | Estado | Cenario | Setup | Acao | Esperado |
| --- | --- | --- | --- | --- | --- |
| AUTO-01 | Implementado | Arranque do script | Script carrega no runtime fake | Avaliar o ficheiro | Faz um `HTTP.Request` inicial e agenda timer recorrente de 30s |
| AUTO-02 | Implementado | Clique com sistema online | Resposta HTTP `200` com `state=on` | Clique no interruptor | Faz `Switch.Set(on=true)` e `Switch.SetConfig(detached)` |
| AUTO-03 | Implementado | Falha HTTP com retry | Estado inicial online | Clique e falha HTTP | Aguarda 2s, repete check e so depois entra em offline |
| AUTO-04 | Implementado | Evento duplicado | Ultimo estado ja processado igual ao novo | Novo evento com o mesmo estado | Ignora o evento e nao faz novo `HTTP.Request` |
| AUTO-05 | Implementado | Clique durante `is_processing` | Primeiro comando ainda em curso | Varios cliques seguidos | Guarda apenas o ultimo `pending_state` e processa-o no fim |
| AUTO-06 | Implementado | Primeira transicao para offline | Estado inicial online | Clique seguido de falha e retry falhado | Configura `flip`, ativa `zigbee_initializing` e liberta depois do timeout |
| AUTO-07 | Pendente | Segundo clique em offline | Ja esta em modo offline | Novo clique com HA ainda offline | Idealmente nao volta a fazer `Switch.SetConfig(flip)` |

## Matriz de testes em hardware

| ID | Cenario | Procedimento | Esperado |
| --- | --- | --- | --- |
| HW-01 | Confirmar `detached` real | HA e Zigbee2MQTT online, clicar no interruptor | Nao ha corte fisico de alimentacao; HA trata a automacao |
| HW-02 | Confirmar `flip` real | Desligar HA ou Zigbee2MQTT, clicar no interruptor | A luz volta a responder fisicamente pelo Shelly |
| HW-03 | Primeiro clique apos transicao para offline | Sistema online, provocar falha, clicar logo a seguir | Validar se nao existe clique "perdido" no mundo real |
| HW-04 | Timing de arranque Zigbee | Em offline, restaurar alimentacao da lampada e testar durante os primeiros segundos | Confirmar que o bloqueio temporario evita comportamento instavel |
| HW-05 | Dois cliques rapidos | Fazer dois cliques curtos durante uma transicao | Confirmar que o ultimo estado desejado e o aplicado |

## Ficheiros de teste

- `src/ha_watchdog.js`: script principal de producao, mantido sem adaptacoes para testes
- `test/fake_shelly_runtime.js`: simulador local de `Shelly`, `Timer`, `Date.now()` e `print()`
- `test/load_ha_watchdog.js`: carrega o script original num `vm` e expoe estado interno so no contexto de teste
- `test/ha_watchdog.test.js`: cenarios automatizados alinhados com a matriz acima
- `.devcontainer/`: ambiente de desenvolvimento para abrir o repositorio num container com Node
- `scripts/test-node.sh`: runner simples para executar os testes quando ja estas dentro do devcontainer
- `scripts/test-in-docker.sh`: runner para executar os testes num container Node sem instalar Node no host

## Limites conhecidos

Os testes locais ajudam muito a validar a logica, mas nao substituem:

- a mudanca eletrica real entre `detached` e `flip`
- o comportamento fisico da carga ligada ao relay
- os timings reais de boot da lampada Zigbee
- a experiencia do primeiro clique apos perda de HA
