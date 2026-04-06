# `ha_watchdog.js` TODO

Contexto: este script corre num Shelly Plus 1, por isso as prioridades sao robustez do fluxo assincrono, reducao de chamadas RPC/HTTP desnecessarias e minimizacao de configuracoes persistentes repetidas.

## Como mapear com o codigo

- Cada tarefa tem um ID estavel no formato `HWD-xxx`.
- O mesmo ID aparece no `ha_watchdog.js` como marcador inline, por exemplo: `TODO(P0) [HWD-001]`.
- Se o mesmo ID aparece em varios pontos do JS, significa que todos esses pontos fazem parte da mesma tarefa.

## Prioridades

- `P0`: corrigir primeiro; risco funcional, concorrencia ou potencial desgaste desnecessario.
- `P1`: melhoria com impacto real em simplicidade, custo de execucao ou manutencao.
- `P2`: limpeza, observabilidade e reducao de risco futuro.

## P0 - Riscos funcionais e de desgaste

### HWD-001 - Serializar verificacoes HTTP

- Marcador inline: `TODO(P0) [HWD-001]`
- Onde aparece: chamada `HTTP.Request` em `do_online_check()`
- Problema: hoje o script pode iniciar varios checks ao mesmo tempo por timer, retry e comandos do interruptor.
- Porque importa no Shelly: mais requests em voo significam mais alocacoes, mais callbacks concorrentes e mais estados dificeis de prever num dispositivo pequeno.
- Abordagem sugerida: introduzir um `check_in_flight` e impedir novos checks enquanto um estiver a decorrer; quem precisar do resultado deve esperar pelo mesmo ciclo.
- Conclusao esperada: nunca existe mais de um `HTTP.Request` ativo ao mesmo tempo.

### HWD-002 - Substituir o callback global unico

- Marcador inline: `TODO(P0) [HWD-002]`
- Onde aparece: atribuicao a `online_check_callback`
- Problema: um unico slot global pode ser sobrescrito por outro pedido antes da resposta chegar.
- Porque importa: um comando pode ficar sem callback de retorno e deixar `is_processing` preso.
- Abordagem sugerida: usar fila de callbacks, ou melhor ainda, um fluxo centralizado onde os interessados no mesmo check se registam e recebem o mesmo resultado.
- Conclusao esperada: timer, retry e `processCommand()` conseguem coexistir sem perder callbacks.

### HWD-003 - Integrar o retry no mesmo fluxo

- Marcador inline: `TODO(P0) [HWD-003]`
- Onde aparece: `Timer.set(2000, false, do_online_check)` no retry
- Problema: o retry cria um novo check separado em vez de continuar o fluxo do check anterior.
- Porque importa: aumenta a probabilidade de corrida com o callback global e pode duplicar trabalho de rede.
- Abordagem sugerida: o retry deve correr dentro do mesmo mecanismo de `in-flight check`, mantendo os mesmos waiters/callbacks.
- Conclusao esperada: um check falhado seguido de retry continua a entregar um unico resultado coerente a quem estava a espera.

### HWD-004 - Parar `Switch.SetConfig` repetido

- Marcador inline: `TODO(P0) [HWD-004]`
- Onde aparece: ramos offline e online em `processCommand()`
- Problema: `Switch.SetConfig` e chamado em cada comando, mesmo quando o modo ja esta correto.
- Porque importa no Shelly: configuracao tende a ser persistente; repetir isto pode ser desperdicio e e precisamente o tipo de operacao que convem minimizar num dispositivo com flash limitada.
- Abordagem sugerida: comparar `current_mode` antes de reconfigurar e chamar `Switch.SetConfig` apenas em transicoes reais `online <-> offline`.
- Conclusao esperada: um clique normal nao reescreve config se o modo atual ja for o pretendido.

### HWD-005 - Validar o primeiro clique na transicao para offline

- Marcador inline: `TODO(P0) [HWD-005]`
- Onde aparece: antes de `processCommand(current_state)` no handler do input
- Problema: o clique que deteta a falha pode apenas mudar o modo para `flip` sem aplicar logo o efeito esperado na carga.
- Porque importa: o principal objetivo deste script e garantir controlo local fiavel quando o HA falha.
- Abordagem sugerida: testar em hardware o primeiro clique apos perder HA; se necessario, aplicar explicitamente o estado desejado ou ajustar a estrategia de transicao.
- Conclusao esperada: o utilizador nao sente um clique "perdido" quando o sistema entra em modo offline.

## P1 - Simplificar estado e reduzir custo de execucao

### HWD-101 - Remover `offline_mode_since` se continuar sem uso

- Marcador inline: `TODO(P1) [HWD-101]`
- Onde aparece: declaracao global e atribuicao com `Date.now()`
- Problema: a variavel e escrita mas nao participa em nenhuma decisao.
- Porque importa: menos estado global significa menos memoria ocupada e menos carga mental ao manter o script.
- Abordagem sugerida: remover a variavel e a atribuicao, a menos que venha a ser usada para timeout, telemetria ou diagnostico.
- Conclusao esperada: desaparece do codigo sem alterar comportamento.

### HWD-102 - Evitar `Switch.Set` redundante

- Marcador inline: `TODO(P1) [HWD-102]`
- Onde aparece: ramo online em `processCommand()`
- Problema: o relay e forcado para `on` sempre que entra no caminho online.
- Porque importa: e mais uma RPC por evento, mesmo quando o relay ja esta ligado.
- Abordagem sugerida: ler o estado atual antes de chamar `Switch.Set`, ou limitar esta chamada a transicoes de modo.
- Conclusao esperada: ha menos RPCs sem perder a garantia de alimentacao da lampada.

### HWD-103 - Avaliar `online_status` como boolean

- Marcador inline: `TODO(P1) [HWD-103]`
- Onde aparece: declaracao de `online_status`
- Problema: `0/1` funciona, mas deixa o codigo mais verboso e menos semantico.
- Porque importa: simplifica condicoes e reduz comparacoes espalhadas pelo script.
- Abordagem sugerida: trocar para `true/false` e rever os testes associados.
- Conclusao esperada: condicoes como `if (online_status)` ficam mais diretas sem alterar a logica.

## P2 - Limpeza, observabilidade e manutencao

### HWD-201 - Trocar locais imutaveis para `const`

- Marcador inline: `TODO(P2) [HWD-201]`
- Onde aparece: varios locais (`old_status`, `interval`, `state_to_process`, `current_state`)
- Problema: varias variaveis locais sao declaradas com `let` sem precisarem de reatribuicao.
- Porque importa: nao traz grande ganho de performance, mas reduz ambiguidade e o risco de erro durante futuras alteracoes.
- Abordagem sugerida: fazer uma passagem de limpeza e trocar apenas os casos realmente imutaveis.
- Conclusao esperada: o codigo fica mais legivel e com menos pontos de reatribuicao acidental.

### HWD-202 - Consolidar estados de modo

- Marcador inline: `TODO(P2) [HWD-202]`
- Onde aparece: declaracao de `current_mode`
- Problema: os valores `"online"`, `"offline"` e `"unknown"` estao hardcoded.
- Porque importa: um typo futuro num valor de modo pode introduzir bugs subtis.
- Abordagem sugerida: centralizar estes valores em constantes de modo no topo do ficheiro.
- Conclusao esperada: comparacoes de modo passam a reutilizar os mesmos simbolos.

### HWD-203 - Adicionar um `DEBUG` para os logs

- Marcador inline: `TODO(P2) [HWD-203]`
- Onde aparece: junto da configuracao global
- Problema: o script faz muitos `print()` e varios sao puramente verbosos.
- Porque importa no Shelly: menos log significa menos ruido, menos trabalho por evento e diagnostico mais limpo quando houver erro real.
- Abordagem sugerida: criar `const DEBUG = false` e encapsular logs detalhados numa funcao tipo `debug()`.
- Conclusao esperada: em producao ficam apenas erros e transicoes relevantes; em diagnostico, o nivel detalhado pode ser reativado.

### HWD-204 - Rever placeholders de configuracao sensivel

- Marcador inline: `TODO(P2) [HWD-204]`
- Onde aparece: comentarios no bloco de configuracao inicial
- Problema: placeholders comentados sao uteis, mas se estiverem errados confundem rapidamente quem editar o script.
- Porque importa: reduz erros manuais ao atualizar token, dominio ou porta.
- Abordagem sugerida: manter placeholders neutros e corretos, sem expor segredos reais.
- Conclusao esperada: a secao de configuracao continua segura e mais clara para manutencao.

### HWD-205 - Avaliar configuracao por KVS no futuro

- Onde aparece: fluxo de deploy/testes em Shelly real
- Problema: hoje a configuracao de `ha_domain`, `ha_port` e `ha_token` e injectada no deploy para manter alteracoes pequenas e explicitas.
- Porque importa: KVS permitiria separar configuracao por equipamento sem gerar codigo remoto diferente.
- Abordagem sugerida: manter a estrategia actual de injectar configuracao no upload e avaliar uma migracao futura para KVS apenas quando houver beneficio operacional claro.
- Conclusao esperada: a opcao fica documentada sem forcar um refactor agora.

## Ordem sugerida de implementacao

1. HWD-004
2. HWD-001
3. HWD-002
4. HWD-003
5. HWD-005
6. HWD-101
7. HWD-102
8. HWD-103
9. HWD-203
10. HWD-201
11. HWD-202
12. HWD-204
