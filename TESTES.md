# Testes do projeto

## Estrutura de teste

Foram definidos dois niveis de validacao:

- testes locais com simulador do runtime Shelly para validar logica, temporizadores e chamadas RPC
- testes em hardware para confirmar comportamento fisico, timings reais e UX do clique

O `shelly_scripts/ha_watchdog.js` pode permanecer igual ao script de producao. Nos testes, ele e carregado como texto num `vm` com `Shelly`, `Timer`, `Date.now()` e `print()` simulados.

## Contrato atual da suite

Esta suite passa a servir como contrato do comportamento desejado para as correcoes P0.

- `Regressao base`: comportamento estavel que deve continuar a funcionar
- `Alvo P0`: comportamento esperado apos as correcoes, mesmo que hoje algum teste ainda falhe
- `Manual obrigatorio`: comportamento que continua a exigir validacao em Shelly fisico

## Usar com VS Code Dev Containers

Este repositorio inclui configuracao em `.devcontainer/devcontainer.json` para abrir o projeto diretamente num container com Node 22, `git` e `ripgrep`.

Fluxo recomendado no VS Code:

1. Instalar a extensao `Dev Containers`
2. Abrir a pasta do repositorio no VS Code
3. Executar `Dev Containers: Reopen in Container`
4. Correr os testes dentro do container com `./scripts/test-node.sh`

Se preferires nao usar o VS Code, podes correr os mesmos testes num container efemero com:

```bash
./scripts/test-in-docker.sh
```

Os scripts `test-node.sh` e `test-in-docker.sh` usam o reporter `spec` com `FORCE_COLOR=1`, para tornar mais visivel na CLI o que passou e o que falhou.

## Matriz de testes automatizaveis

| ID | Tipo | HWD | Cenario | Setup | Acao | Esperado |
| --- | --- | --- | --- | --- | --- | --- |
| AUTO-01 | Regressao base | - | Arranque do script | Script carrega no runtime fake | Avaliar o ficheiro | Faz um `HTTP.Request` inicial e agenda o timer recorrente inicial de arranque |
| AUTO-01B | Alvo P0 | - | Arranque com Shelly ainda em `flip` | Script arranca com relay alimentado e `in_mode=flip` | Responder `ONLINE` ao check inicial e fazer o primeiro clique | O arranque reconcilia `detached` antes do primeiro clique util e evita o corte fisico seguido de religar |
| AUTO-02 | Regressao base | - | Clique com sistema online | Resposta HTTP `200` com `state=on` | Clique no interruptor | Mantem relay ligado e aplica `detached` |
| AUTO-03 | Alvo P0 | HWD-003 | Falha HTTP de fundo com retry | Estado inicial online | Check sem clique e primeira resposta falha | O resultado final so e entregue apos o retry, sem transicao offline intermédia |
| AUTO-03B | Alvo P0 | HWD-003/HWD-005 | Estado `off` confirmado pelo HA sem retry | Estado inicial online | Clique e resposta HTTP `200` com `state=off` | Entra logo em `offline`, sem esperar pelo retry |
| AUTO-03C | Alvo P0 | HWD-003/HWD-005 | HA offline com clique sem retry | Estado inicial online | Clique e erro de ligacao ao HA | Entra logo em `offline`, sem esperar 2s por retry |
| AUTO-04 | Regressao base | - | Evento duplicado | Ultimo estado ja processado igual ao novo | Novo evento com o mesmo estado | Ignora o evento e nao faz novo `HTTP.Request` |
| AUTO-05 | Regressao base | - | Varios cliques durante `is_processing` | Primeiro comando ainda em curso | Emitir pelo menos tres estados seguidos | Guarda apenas o ultimo `pending_state` e processa-o no fim |
| AUTO-06 | Alvo P0 | HWD-005 | Primeira transicao para offline | Estado inicial online | Clique seguido de falha | Configura `flip`, ativa `zigbee_initializing` e liberta depois do timeout |
| AUTO-06B | Alvo P0 | HWD-005 | Primeiro clique util na entrada em offline | Estado inicial online com relay ligado | Clique seguido de falha | A transicao para `flip` aplica logo o estado fisico final esperado da carga |
| AUTO-07 | Alvo P0 | HWD-004 | Offline estavel sem reconfiguracao repetida | Ja esta em modo offline | Novo clique com HA ainda offline | Nao volta a chamar `Switch.SetConfig(flip)` |
| AUTO-08 | Alvo P0 | HWD-001 | Serializacao de checks HTTP | Timer, clique e retry disputam o fluxo | Provocar sobreposicao de pedidos | Nunca existe mais de um `HTTP.Request` pendente |
| AUTO-09 | Alvo P0 | HWD-002 | Multiplos consumidores do mesmo check | Timer e comando pedem verificacao sobreposta | Responder a um unico check | Todos recebem o mesmo resultado sem perda de callback |
| AUTO-10 | Alvo P0 | HWD-003 | Retry no mesmo ciclo logico | Check falha e faz retry | Responder sucesso no retry | Existe um unico desfecho funcional para os waiters do check |
| AUTO-11 | Alvo P0 | HWD-004 | Online estavel sem reconfiguracao repetida | Ja esta em modo online | Cliques repetidos com HA online | Nao volta a chamar `Switch.SetConfig(detached)` |
| AUTO-12 | Alvo P0 | HWD-004 | Offline estavel sem reconfiguracao repetida | Ja esta em modo offline | Cliques repetidos com HA offline | Nao volta a chamar `Switch.SetConfig(flip)` |
| AUTO-13 | Alvo P0 | HWD-001/HWD-002 | Overlap entre timer e clique | Timer recorrente dispara antes do clique | Fazer clique com check em curso | Nao ha checks paralelos nem comando preso |
| AUTO-14 | Alvo P0 | HWD-001/HWD-002/HWD-003 | Overlap entre retry e novo clique | Retry pendente apos falha inicial | Novo clique antes da nova verificacao | Nao duplica trabalho e preserva o ultimo estado desejado |
| AUTO-15 | Alvo P0 | HWD-001/HWD-002 | Clique durante check inicial | O check de arranque ainda esta em voo | Clicar antes da primeira resposta HTTP | O comando reaproveita o resultado do check inicial sem novo pedido |
| AUTO-16 | Alvo P0 | HWD-001/HWD-002/HWD-003 | Retry partilhado entre timer e clique | Timer e clique partilham o mesmo check | Falhar o primeiro pedido e responder no retry | O retry continua a servir todos os waiters sem abrir um segundo fluxo |
| AUTO-17 | Alvo P0 | HWD-004/HWD-005 | Offline estavel sem reabrir bloqueio Zigbee | Ja entrou uma vez em `offline` | Novo clique mantendo HA offline | Nao repete a logica de primeira entrada nem reabre o bloqueio |
| AUTO-17B | Alvo P0 | - | Recuperacao para online sem religar um clique `OFF` | Sistema em `flip` com relay ligado e HA recuperado | Clique `OFF` que desencadeia o regresso a `online` | Volta a `detached` sem religar automaticamente a carga |
| AUTO-18 | Alvo P0 | HWD-002 | Varios waiters no mesmo check | Dois callbacks registam-se no mesmo ciclo | Responder a um unico check manual | Todos os waiters recebem o mesmo resultado uma unica vez |
| AUTO-19 | Alvo P0 | HWD-003 | Novo waiter durante retry pendente | Um check falha, agenda retry e recebe mais um waiter | Responder apenas no retry do mesmo ciclo | O waiter tardio espera pelo retry sem abrir um fluxo novo |
| AUTO-20 | Alvo P0 | HWD-003 | Retry pendente promovido para interativo | Um check de fundo falha e agenda retry | Fazer clique antes do retry disparar e falhar de novo | O ciclo passa a fast-fail e fecha `offline` sem nova espera de 2s |
| ZHA-01 | Regressao ZHA | - | Endpoint do modo ZHA | `zigbee_integration=zha` | Arrancar o script | Consulta o endpoint autenticado `/api/` |
| ZHA-02 | Regressao ZHA | - | HA online em modo ZHA | Resposta `200` com `API running.` | Concluir o check | Considera o sistema online e aplica `detached` quando necessario |
| ZHA-03 | Regressao ZHA | - | Resposta `200` invalida | Corpo sem a confirmacao da API | Concluir o check | Nao cria um falso estado online |
| ZHA-04 | Regressao ZHA | HWD-005 | HA indisponivel em modo ZHA | Estado inicial online | Falhar o check disparado por clique | Ativa imediatamente o fallback local |
| ZHA-05 | Regressao ZHA | - | Token invalido em modo ZHA | Estado inicial online | Responder `401` | Considera HA offline e aplica `flip` |

Nota: os testes marcados como `Alvo P0` podem falhar antes da implementacao das HWD P0, porque definem o comportamento de destino e nao apenas o comportamento atual.

## Avaliação da mudança de modo nas verificações periódicas

Para reproduzir os ensaios da [#11](https://github.com/teixemf/shelly_scripts/issues/11), corre `node --test tests/experiments/periodic_mode.test.js` na raiz do repositório.

O simulador compara o watchdog actual com um protótipo que aplica `flip` ou `detached` depois do resultado final de uma verificação em segundo plano. O protótipo aguarda a confirmação de `Switch.SetConfig` e deixa os comandos já em curso seguir o fluxo habitual. Cada chamada a `Switch.SetConfig` conta como uma operação de escrita da configuração. O atraso de 25 ms na confirmação da escrita e a espera de um segundo pela falha HTTP são parâmetros do ensaio. A contagem de escritas físicas e a latência do relé ficam por medir no dispositivo.

| Cenário | Mudança por clique | Mudança periódica no protótipo |
| --- | --- | --- |
| Falha HTTP confirmada antes do primeiro clique | A saída muda depois da falha HTTP e da confirmação de `flip`. | A saída muda no próprio clique quando `flip` já está activo. |
| Falha HTTP isolada, seguida de sucesso na nova tentativa | 0 escritas de configuração. | 0 escritas de configuração. |
| Oito resultados alternados em pares, com quatro mudanças confirmadas e sem cliques | 0 escritas de configuração. | 4 escritas de configuração, uma por mudança. |
| Recuperação com o relé desligado | O clique seguinte volta a alimentar a lâmpada em `flip` antes de passar a `detached`. | Passa a `detached` com a saída desligada. O clique seguinte deixa a lâmpada sem alimentação. |
| Clique durante a escrita de `flip` pedida em segundo plano | A falha confirmada no clique muda o modo e aplica uma inversão. | O clique chega em `detached`. Depois da escrita, é marcado como processado e a saída fica no mesmo estado. |
| Clique que partilha a verificação e novos cliques enquanto aguarda a escrita | Uma escrita, uma inversão e tratamento do último estado pendente. O duplicado durante a protecção é ignorado. | O comando em curso segue o mesmo fluxo e obtém o mesmo resultado. |

A avaliação favorece a mudança por clique. Antecipar `flip` beneficia o primeiro clique quando a configuração já foi aplicada, mas a janela da escrita pode deixar um clique sem efeito. Antecipar `detached` pode deixar a lâmpada sem alimentação. Para reconsiderar a mudança periódica, é preciso validar os cliques durante a escrita e definir como recuperar a alimentação com a saída desligada. [Issue #6](https://github.com/teixemf/shelly_scripts/issues/6)

## Alimentação da lâmpada ao regressar a `detached`

Para reproduzir os ensaios da [#6](https://github.com/teixemf/shelly_scripts/issues/6), corre `node --test tests/experiments/recovery_power.test.js` na raiz do repositório. O protótipo pode repor a alimentação com `Switch.Set(on: true)` depois de confirmar a mudança para `detached`, quando a leitura do relé indica uma saída desligada.

| Saída depois do clique de recuperação | Preservar a saída | Repor a alimentação no protótipo |
| --- | --- | --- |
| Desligada | O relé fica desligado. O próximo `light.turn_on` fica sem efeito enquanto a lâmpada estiver sem alimentação. | O relé volta a ligar, contrariando o clique. O próximo comando pode chegar durante o arranque Zigbee. |
| Ligada | O relé permanece ligado. O arranque Zigbee começa quando o clique repõe a alimentação em `flip`. | A saída e o tempo de arranque são iguais, sem escrita adicional no relé. |

A política escolhida é preservar a saída para respeitar o clique que desencadeia a recuperação. Em ambos os casos, `initial_state=on` configura o estado do relé quando o próprio Shelly recebe alimentação. O comando `light.turn_on` destina-se à lâmpada Zigbee e só pode surtir efeito quando esta tem alimentação e está disponível.

O simulador pressupõe um arranque Zigbee de 3 segundos a partir da reposição da alimentação. A duração real e o resultado do primeiro comando do Home Assistant são verificados com o procedimento MAN-06. [Testes manuais](TESTES_MANUAIS.md#man-06--recuperação-para-online-após-fallback)

## Matriz de testes em hardware

| ID | Tipo | HWD | Cenario | Procedimento | Esperado |
| --- | --- | --- | --- | --- | --- |
| HW-01 | Manual obrigatorio | - | Confirmar `detached` real | Infraestrutura validada pelo modo configurado online; clicar no interruptor | Nao ha corte fisico de alimentacao; HA trata a automacao |
| HW-02 | Manual obrigatorio | HWD-005 | Confirmar `flip` real apos falha e UX do clique de transicao | Indisponibilizar a infraestrutura validada pelo modo configurado, clicar e registar o efeito | O Shelly entra em `flip` e a UX real do clique que provoca a transicao fica registada |
| HW-04 | Manual obrigatorio | HWD-005 | Timing de arranque Zigbee | Em offline, restaurar alimentacao da lampada e testar durante os primeiros segundos | Confirmar que o bloqueio temporario evita comportamento instavel |
| HW-05 | Manual obrigatorio | HWD-001/HWD-002 | Dois cliques rapidos | Fazer dois cliques curtos durante uma transicao | Confirmar que o ultimo estado desejado e o aplicado |
| HW-06 | Manual obrigatorio | - | Recuperacao para online apos fallback | Restabelecer a infraestrutura validada pelo modo configurado e observar o regresso a `detached` | O sistema retoma o comportamento online esperado |
| HW-07A | Manual obrigatorio | HWD-004 | Reconfiguracao estavel em online | Repetir cliques ja em online estavel | Nao observar reconfiguracoes `detached` repetitivas desnecessarias |
| HW-07B | Manual obrigatorio | HWD-004 | Reconfiguracao estavel em offline | Repetir cliques ja em offline estavel | Nao observar reconfiguracoes `flip` repetitivas desnecessarias |
| HW-08 | Manual obrigatorio | HWD-001/HWD-002/HWD-003 | Clique durante retry/instabilidade | Introduzir falha intermitente e clicar durante o retry | O sistema nao fica preso e prevalece o ultimo comando |

## Fluxo assistido em CLI

Para Shelly real, o fluxo recomendado do dia a dia passa a ser:

```bash
make deploy test
```

Esse comando:

- faz deploy de uma copia de teste do script com nome remoto `TEST-<basename>`
- valida o dispositivo e o estado observavel por RPC
- abre uma CLI assistida para o developer registar `PASS`, `FAIL` ou `SKIP` nos cenarios fisicos

O fluxo assistido nao altera `ha_watchdog.js` para testes e nao automatiza sequencias repetidas de cortes do relay.

Nota: `make test`, sem `deploy`, fica reservado aos testes unitarios locais.

## Caracterizacao do risco de factory reset

O estudo do numero maximo de ciclos e do intervalo entre ciclos admissivel para a lampada Zigbee **nao** faz parte de `make deploy test`.

Esse trabalho fica isolado em:

```bash
ALLOW_RELAY_CHARACTERIZATION=YES make characterize-relay-reset-window
```

Regras:

- usar apenas uma lampada de teste dedicada
- executar de forma assistida
- nao correr no setup principal
- registar ciclos, intervalo e resultado observado

## Ficheiros de teste

- `shelly_scripts/ha_watchdog.js`: script principal de producao, mantido sem adaptacoes para testes
- `tests/runtime/fake_shelly_runtime.js`: simulador local de `Shelly`, `Timer`, `Date.now()` e `print()`
- `tests/runtime/load_ha_watchdog.js`: carrega o script original num `vm` no contexto de teste
- `tests/specs/ha_watchdog.test.js`: cenarios automatizados alinhados com a matriz acima
- `.devcontainer/`: ambiente de desenvolvimento para abrir o repositorio num container com Node
- `scripts/test-node.sh`: runner simples para executar os testes quando ja estas dentro do devcontainer
- `scripts/test-in-docker.sh`: runner para executar os testes num container Node sem instalar Node no host
- `TESTES_MANUAIS.md`: checklist para validacao em hardware Shelly real

## Limites conhecidos

Os testes locais ajudam muito a validar a logica, mas nao substituem:

- a mudanca eletrica real entre `detached` e `flip`
- o comportamento fisico da carga ligada ao relay
- os timings reais de boot da lampada Zigbee
- a experiencia do primeiro clique apos perda de HA
