# Bateria de testes manuais (Shelly físico)

Este ficheiro lista cenários que **não** podem ser validados de forma fiável em testes locais, porque dependem do comportamento elétrico e físico do Shelly e da lâmpada Zigbee.

## Pré-condições

- Script `shelly_scripts/ha_watchdog.js` instalado no Shelly Plus 1.
- Interruptor físico ligado ao `input:0`.
- Lâmpada Zigbee ligada através do relay do Shelly.
- Home Assistant e Zigbee2MQTT acessíveis para cenários online.
- Log em tempo real do Shelly disponível para observar mensagens.

## Como interpretar os testes

- Há dois momentos diferentes que convém avaliar separadamente.
- Primeiro: a transição de `online` para `offline`, onde o Shelly detecta a falha e muda o `input` para `flip`.
- Segundo: o comportamento dos cliques depois dessa transição, quando o fallback local já está activo.
- No código actual, o comportamento normal é este: o primeiro clique após a falha serve para detectar que HA/Z2M estão indisponíveis e mudar o Shelly para `offline` com `flip`.
- No código actual, não é suposto assumir que esse primeiro clique já muda a carga. Em condições normais, quem deve passar a controlar a carga é o clique seguinte, depois da transição concluída.
- Por isso, quando esse primeiro clique não muda logo a luz, isso não deve ser tratado como falha do teste de activação do fallback. Esse caso deve ser avaliado separadamente no teste dedicado ao “clique perdido”.
- Cada teste está organizado em quatro blocos:
- `Passos`: o que fazer.
- `Observar`: o que deve aparecer no log ou acontecer na carga.
- `PASS`: quando considerar o teste bem sucedido.
- `FAIL`: quando considerar o teste falhado.

## Casos de teste

### MAN-01 — Modo online mantém controlo no HA (`detached`)

**O que valida:** com HA e Zigbee2MQTT disponíveis, o Shelly não corta alimentação fisicamente à lâmpada e limita-se a entregar o controlo ao fluxo “smart”.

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

**O que valida:** uma falha de HA ou Zigbee2MQTT faz o Shelly abandonar o modo `detached` e preparar o controlo local por alimentação física.

**Passos:**

1. Com sistema online, desligar HA **ou** simular indisponibilidade do endpoint.
2. Clicar no interruptor.
3. Confirmar no log a transição para `offline`.
4. Fazer novo clique físico.

**Observar:**

- O clique do passo 2 serve para forçar a verificação e a mudança de modo.
- No código actual, o comportamento normal é o clique do passo 2 não mudar logo a carga.
- Se isso acontecer, esse facto deve ser ignorado para efeitos do resultado deste teste.
- Nessa situação, o tester deve prosseguir para o passo 4 e validar o comportamento do clique seguinte.
- O log deve mostrar falha de ligação, retry se aplicável, estado `OFFLINE` e configuração de modo `flip`.
- Se for a primeira entrada em `offline`, pode aparecer um bloqueio temporário de segurança.
- Depois da transição concluída, o clique seguinte já deve actuar como interruptor tradicional.

**PASS:** o Shelly muda para `flip` e os cliques seguintes passam a controlar localmente a alimentação.

**FAIL:** o sistema detecta a falha mas não entra em `flip`, ou entra em `flip` mas o clique seguinte continua sem controlar a carga.

---

### MAN-03 — Primeiro clique após transição para offline

**O que valida:** se existe margem para melhorar a UX, fazendo com que o clique que detecta a falha e provoca a ida para `offline` já produza efeito visível na carga.

**Passos:**

1. Começar online.
2. Forçar falha de HA/Z2M.
3. Fazer o clique que desencadeia a transição para `offline`.
4. Observar se esse clique já teve efeito na carga.

**Observar:**

- Antes do clique do passo 3, o sistema ainda pode estar em `detached`, apesar de HA/Z2M já estarem indisponíveis.
- No log, esse clique deve desencadear a detecção de falha, eventual retry, entrada em `OFFLINE` e mudança para `flip`.
- No código actual, o resultado normal é esse clique não desligar nem ligar logo a carga.
- Se a carga só reagir no clique seguinte, isso está alinhado com o comportamento actual do script.
- Este teste existe para confirmar explicitamente essa limitação actual ou detectar uma futura melhoria.

**PASS:** o clique que provoca a ida para `offline` não tem efeito imediato na carga, mas o sistema entra correctamente em `offline` e o clique seguinte já controla a carga.

**FAIL:** o sistema nem entra correctamente em `offline`, ou a carga continua sem reagir mesmo no clique seguinte.

---

### MAN-04 — Janela de inicialização Zigbee

**O que valida:** logo após restaurar alimentação, o script protege a lâmpada Zigbee de cliques instáveis durante o arranque.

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

**O que valida:** enquanto o script ainda está a processar uma transição, o estado final aplicado corresponde ao último clique relevante.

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

**O que valida:** o sistema sai do fallback quando a infraestrutura regressa e volta ao comportamento “smart” sem perder segurança local.

**Passos:**

1. Colocar sistema em `offline` com fallback activo.
2. Restabelecer HA/Z2M.
3. Aguardar o próximo ciclo de verificação ou clicar no interruptor.

**Observar:**

- Em `offline`, o Shelly deve estar em `flip` e o controlo local deve funcionar.
- Depois de HA/Z2M voltarem, a mudança para `online` pode só acontecer no próximo ciclo de verificação ou no próximo clique.
- O log deve mostrar nova verificação com estado `ONLINE` e reconfiguração para `detached`.

**PASS:** o sistema regressa a `detached` e retoma o comportamento “smart”.

**FAIL:** a infraestrutura volta, mas o Shelly permanece preso em `flip` sem motivo válido.

## Registo sugerido por teste

- Resultado: `PASS` / `FAIL`
- Data/hora
- Versão/commit do script testado
- Logs relevantes do Shelly
- Observações de UX: atrasos, clique perdido, comportamento inesperado
