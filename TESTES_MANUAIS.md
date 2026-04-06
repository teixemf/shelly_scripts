# Bateria de testes manuais (Shelly físico)

Este ficheiro lista cenários que **não** podem ser validados de forma fiável em testes locais, porque dependem do comportamento elétrico e físico do Shelly e da lâmpada Zigbee.

## Pré-condições

- Script de teste `TEST-ha_watchdog` carregado no Shelly Plus 1, tipicamente via `make deploy`.
- Interruptor físico ligado ao `input:0`.
- Lâmpada Zigbee ligada através do relay do Shelly.
- Home Assistant e Zigbee2MQTT acessíveis para cenários online.
- Log em tempo real do Shelly disponível para observar mensagens.

## Fluxo recomendado

Para o trabalho diario em hardware, o fluxo recomendado e usar:

```bash
make deploy test
```

A CLI assistida cobre as verificacoes automaticas seguras por API e guia o developer nos passos fisicos que continuam a exigir observacao humana.

`make test`, sem `deploy`, deve ser usado apenas para a suite local automatizada.

Importante:

- o fluxo normal nao deve fazer cortes automaticos repetidos do relay
- a caracterizacao do limiar de factory reset da lampada Zigbee fica fora desta bateria e deve usar uma lampada de teste dedicada

## Como interpretar os testes

- Há dois momentos diferentes que convém avaliar separadamente.
- Primeiro: a transição de `online` para `offline`, onde o Shelly deteta a falha e muda o `input` para `flip`.
- Segundo: o comportamento dos cliques depois dessa transição, quando o fallback local já está ativo.
- O caso `HWD-005` continua a ser um teste manual obrigatório.
- Cada teste está organizado em cinco blocos:
- `Risco coberto`: que HWD este teste ajuda a fechar.
- `Passos`: o que fazer.
- `Observar`: o que deve aparecer no log ou acontecer na carga.
- `PASS`: quando considerar o teste bem sucedido.
- `FAIL`: quando considerar o teste falhado.

## Casos de teste

### MAN-01 — Modo online mantém controlo no HA (`detached`)

**Risco coberto:** validacao base do comportamento online.

**Passos:**

1. Garantir HA e Zigbee2MQTT online.
2. Clicar no interruptor.
3. Confirmar no log que o sistema ficou, ou permaneceu, em `online`.
4. Validar que a lâmpada não perde alimentação física.

**Observar:**

- O sistema deve ficar em `online`.
- O log deve mostrar mensagens de `ONLINE` e configuração de modo `detached`.
- A lâmpada não deve perder alimentação física nem dar sinais de reboot Zigbee.

**PASS:** o Shelly mantém `detached` e a luz continua alimentada fisicamente.

**FAIL:** o Shelly entra em `offline`, muda para `flip` sem razão, ou a lâmpada reinicia por corte de energia.

---

### MAN-02 — Queda de HA/Z2M ativa fallback local (`flip`)

**Risco coberto:** `HWD-005` na parte de transição técnica para `offline`.

**Passos:**

1. Com sistema online, desligar HA **ou** simular indisponibilidade do endpoint.
2. Clicar no interruptor para forçar uma verificação.
3. Confirmar no log a falha, o retry se existir e a transição para `offline`.
4. Confirmar no log a configuração para `flip`.
5. Depois da transição concluída, fazer novo clique físico.

**Observar:**

- Este teste valida a mudança técnica para `offline`, não a UX do clique que causou a transição.
- O clique do passo 2 pode não mudar logo a carga; isso não decide o resultado deste caso.
- O log deve mostrar falha de ligação, eventual retry, estado `OFFLINE` e configuração de modo `flip`.
- Se for a primeira entrada em `offline`, pode aparecer um bloqueio temporário de segurança.
- O clique do passo 5 já deve atuar como interruptor tradicional.

**PASS:** o Shelly muda para `flip` e os cliques seguintes passam a controlar localmente a alimentação.

**FAIL:** o sistema deteta a falha mas não entra em `flip`, ou entra em `flip` mas o clique seguinte continua sem controlar a carga.

---

### MAN-03 — Clique que provoca a transição para offline

**Risco coberto:** `HWD-005` na parte de UX do primeiro clique.

**Passos:**

1. Começar online.
2. Forçar falha de HA/Z2M.
3. Fazer o clique que desencadeia a transição para `offline`.
4. Observar se esse clique já teve efeito na carga.
5. Se não teve efeito imediato, fazer um clique seguinte para confirmar recuperação de controlo local.

**Observar:**

- Antes do clique do passo 3, o sistema ainda pode estar em `detached`, apesar de HA/Z2M já estarem indisponíveis.
- No log, esse clique deve desencadear a deteção de falha, eventual retry, entrada em `OFFLINE` e mudança para `flip`.
- O objetivo deste teste é registar explicitamente a UX real do primeiro clique.
- Se a carga só reagir no clique seguinte, isso deve ser registado como limitação observada.

**PASS:** o comportamento observado fica claramente registado e, no pior caso, o sistema entra corretamente em `offline` e o clique seguinte já controla a carga.

**FAIL:** o sistema nem entra corretamente em `offline`, ou a carga continua sem reagir mesmo no clique seguinte.

---

### MAN-04 — Janela de inicialização Zigbee

**Risco coberto:** `HWD-005` e proteção de transição para fallback.

**Passos:**

1. Em offline, restaurar alimentação da lâmpada.
2. Nos primeiros segundos, repetir cliques curtos.
3. Observar logs e estabilidade do comportamento.

**Observar:**

- Ao restaurar alimentação, a lâmpada entra em fase de arranque Zigbee.
- Durante os primeiros segundos, alguns cliques podem ser ignorados de forma intencional.
- O log deve mostrar mensagens de bloqueio ou espera e, no fim, indicação de que o sistema voltou a aceitar comandos.

**PASS:** o bloqueio temporário evita comportamentos erráticos durante o arranque e depois o controlo volta ao normal.

**FAIL:** os cliques durante o arranque provocam comportamento instável, ou o sistema fica bloqueado para além da janela esperada.

---

### MAN-05 — Cliques rápidos em transição

**Risco coberto:** `HWD-001` e `HWD-002`.

**Passos:**

1. Durante uma transição online↔offline, fazer dois cliques rápidos.
2. Observar o estado final aplicado.

**Observar:**

- O primeiro clique deve iniciar processamento.
- O segundo clique pode ficar em espera enquanto o script ainda está ocupado.
- O log pode mostrar `Comando em espera` e depois `Processando comando pendente`.
- O estado final da carga deve corresponder ao último clique relevante.

**PASS:** prevalece o último estado pretendido, sem inconsistências visíveis.

**FAIL:** o estado final fica desalinhado com o último clique, ou surgem efeitos contraditórios entre log e carga.

---

### MAN-06 — Recuperação para online após fallback

**Risco coberto:** validacao base do regresso a `online`.

**Passos:**

1. Colocar sistema em `offline` com fallback ativo.
2. Restabelecer HA/Z2M.
3. Aguardar o próximo ciclo de verificação ou clicar no interruptor.

**Observar:**

- Em `offline`, o Shelly deve estar em `flip` e o controlo local deve funcionar.
- Depois de HA/Z2M voltarem, a mudança para `online` pode só acontecer no próximo ciclo de verificação ou no próximo clique.
- O log deve mostrar nova verificação com estado `ONLINE` e reconfiguração para `detached`.

**PASS:** o sistema regressa a `detached` e retoma o comportamento “smart”.

**FAIL:** a infraestrutura volta, mas o Shelly permanece preso em `flip` sem motivo válido.

---

### MAN-07 — Cliques repetidos em modos estáveis não devem reconfigurar sempre

**Risco coberto:** `HWD-004`.

**Passos:**

1. Com HA online, fazer varios cliques espaçados mantendo o sistema em `online`.
2. Observar se cada clique volta a produzir logs de reconfiguração `detached`.
3. Forçar depois a entrada em `offline`.
4. Ja em `offline` estável, repetir varios cliques.
5. Observar se cada clique volta a produzir logs de reconfiguração `flip`.

**Observar:**

- Deve existir reconfiguração nas transições reais de modo.
- Em modo já estabilizado, o esperado é não observar reconfigurações repetitivas por cada clique.
- Se o log atual ainda mostrar reconfiguração a cada evento, registar isso como evidência de comportamento por corrigir.

**PASS:** a reconfiguração só aparece quando existe transição real `online <-> offline`.

**FAIL:** o sistema volta a reconfigurar o modo em cada clique, mesmo já estando no modo correto.

---

### MAN-08 — Clique durante retry ou instabilidade temporária

**Risco coberto:** `HWD-001`, `HWD-002` e `HWD-003`.

**Passos:**

1. Começar online.
2. Introduzir uma falha temporária que provoque retry.
3. Durante a janela entre a primeira falha e o retry, voltar a clicar no interruptor.
4. Observar logs, estado final e tempo de recuperação.

**Observar:**

- O sistema não deve ficar preso sem resposta.
- O log não deve sugerir fluxos contraditórios ou múltiplas conclusões para o mesmo check.
- O estado final deve corresponder ao último clique relevante.

**PASS:** o sistema mantém coerência durante a instabilidade, não perde o controlo e acaba no estado esperado.

**FAIL:** aparecem sinais de corrida, o sistema fica bloqueado, ou o último clique deixa de prevalecer.

## Registo sugerido por teste

- Resultado: `PASS` / `FAIL`
- Data/hora
- Versão/commit do script testado
- Logs relevantes do Shelly
- Observações de UX: atrasos, clique perdido, comportamento inesperado

## Fecho da HWD-005

Para considerar `HWD-005` encerrada neste projeto, a validacao manual deve incluir pelo menos:

- `MAN-02` para confirmar a transicao tecnica para `offline`
- `MAN-03` para registar a UX do clique que provoca a transicao
- `MAN-04` para garantir que a protecao Zigbee continua coerente

Interpretacao do resultado:

- se o clique que provoca a ida para `offline` ja tiver efeito util na carga, a tarefa pode ser fechada sem alteracao adicional de logica
- se esse clique continuar a ser "perdido", a tarefa nao deve ser dada como concluida apenas com testes locais; deve abrir follow-up de logica no `ha_watchdog.js` com nova validacao em hardware
