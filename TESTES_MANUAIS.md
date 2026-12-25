# Bateria de testes manuais (Shelly físico)

Este ficheiro lista cenários que **não** podem ser validados de forma fiável em testes locais, porque dependem do comportamento elétrico e físico do Shelly e da lâmpada Zigbee.

## Pré-condições

- Script de teste `TEST-ha_watchdog` carregado no Shelly Plus 1, tipicamente via `make deploy`.
- Interruptor físico ligado ao `input:0`.
- Lâmpada Zigbee ligada através do relay do Shelly.
- Infraestrutura configurada acessível para cenários online: HA e Zigbee2MQTT no modo `zigbee2mqtt`, ou HA no modo `zha`.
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

1. Garantir que a infraestrutura configurada está online.
2. Clicar no interruptor.
3. Confirmar no log que o sistema ficou, ou permaneceu, em `online`.
4. Validar que a lâmpada não perde alimentação física.

**Observar:**

- O sistema deve ficar em `online`.
- O log deve mostrar `📡 Verificacao de conectividade concluida: ONLINE`.
- Se houver transição real para `online`, o log deve mostrar `⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)`.
- Em `online` já estável, deve aparecer uma mensagem `✅ Conectividade validada` sem nova reconfiguração.
- A lâmpada não deve perder alimentação física nem dar sinais de reboot Zigbee.

**PASS:** o Shelly mantém `detached` e a luz continua alimentada fisicamente.

**FAIL:** o Shelly entra em `offline`, muda para `flip` sem razão, ou a lâmpada reinicia por corte de energia.

---

### MAN-02 — Queda da infraestrutura validada ativa fallback local (`flip`)

**Risco coberto:** `HWD-005`, incluindo a transição técnica para `offline` e a exigência de que o primeiro clique após a queda tenha efeito útil imediato na carga.

**Passos:**

1. Confirmar visualmente que a luz começa ligada.
2. Com sistema online, desligar HA **ou** simular indisponibilidade do endpoint.
3. Clicar no interruptor para forçar uma verificação.
4. Confirmar de imediato que esse primeiro clique desliga a luz.
5. Confirmar no log a falha e a transição para `offline`.
6. Confirmar no log a configuração para `flip`.
7. Fazer novo clique físico para confirmar que o controlo local continua funcional.

**Observar:**

- Este teste valida tanto a mudança técnica para `offline` como o comportamento funcional exigido no momento da transição.
- O primeiro clique após a queda tem de desligar logo a luz; não é aceitável que só o clique seguinte passe a controlar a carga.
- O log deve mostrar uma falha, por exemplo `❌ Verificacao falhou: Home Assistant indisponivel (erro de ligacao: ...)` ou `❌ Verificacao falhou: resposta HTTP inesperada (codigo: ...)`.
- O log deve mostrar `📡 Verificacao de conectividade concluida: OFFLINE`.
- O log deve mostrar `⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)`.
- Se for a primeira entrada em `offline`, pode aparecer um bloqueio temporário de segurança.
- Se for a primeira entrada em `offline`, também podem aparecer `📍 Primeira vez em modo offline - bloqueando 3s por seguranca` e `✅ Bloqueio de seguranca terminado - pronto para comandos`.
- O clique de confirmação deve voltar a ligar/desligar a carga como num interruptor tradicional.

**PASS:** o primeiro clique desliga logo a luz, o Shelly muda para `flip` e o clique seguinte confirma controlo local funcional.

**FAIL:** o primeiro clique não desliga a luz, o sistema não entra em `flip`, ou o controlo local não fica funcional no clique seguinte.

---

### MAN-05A — Cliques rápidos na transição para offline

**Risco coberto:** `HWD-001` e `HWD-002`.

**Passos:**

1. Preparar uma transição real para `offline`.
2. Fazer um primeiro clique para desencadear a verificação.
3. Fazer um segundo clique 0.3s a 0.7s depois do primeiro, antes de surgir `COMANDO CONCLUIDO`.
4. Aguardar cerca de 4s e observar o estado final aplicado.

**Observar:**

- O primeiro clique deve iniciar processamento.
- O log deve mostrar `▶️  Novo comando do interruptor recebido`.
- O segundo clique pode ficar em espera enquanto o script ainda está ocupado.
- O log deve mostrar `📝 Comando em espera: ON` ou `📝 Comando em espera: OFF`.
- Depois, o log deve mostrar `🔄 Processando comando pendente`.
- Durante a transição, o log deve acabar por mostrar `📡 Verificacao de conectividade concluida: OFFLINE`.
- Se houver mudança de modo, o log deve mostrar `⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)`.
- No fim do ciclo, o log deve mostrar `✅ COMANDO CONCLUIDO - Sistema pronto`.
- O estado final da carga deve corresponder ao último clique relevante durante a ida para `offline`.

**PASS:** prevalece o último estado pretendido, sem inconsistências visíveis, durante a ida para `offline`.

**FAIL:** o estado final fica desalinhado com o último clique, ou surgem efeitos contraditórios entre log e carga.

---

### MAN-05B — Cliques rápidos na transição para online

**Risco coberto:** `HWD-001` e `HWD-002`.

**Passos:**

1. Preparar uma transição real para `online`, partindo de `offline` com fallback ativo.
2. Fazer um primeiro clique para desencadear a verificação.
3. Fazer um segundo clique 0.3s a 0.7s depois do primeiro, antes de surgir `COMANDO CONCLUIDO`.
4. Aguardar cerca de 4s e observar o estado final aplicado.

**Observar:**

- O primeiro clique deve iniciar processamento.
- O log deve mostrar `▶️  Novo comando do interruptor recebido`.
- O segundo clique pode ficar em espera enquanto o script ainda está ocupado.
- O log deve mostrar `📝 Comando em espera: ON` ou `📝 Comando em espera: OFF`.
- Depois, o log deve mostrar `🔄 Processando comando pendente`.
- Durante a transição, o log deve acabar por mostrar `📡 Verificacao de conectividade concluida: ONLINE`.
- Se houver mudança de modo, o log deve mostrar `⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)`.
- No fim do ciclo, o log deve mostrar `✅ COMANDO CONCLUIDO - Sistema pronto`.
- O estado final da carga deve corresponder ao último clique relevante durante o regresso a `online`.

**PASS:** prevalece o último estado pretendido, sem inconsistências visíveis, durante o regresso a `online`.

**FAIL:** o estado final fica desalinhado com o último clique, ou surgem efeitos contraditórios entre log e carga.

---

### MAN-06 — Recuperação para online após fallback

**Risco coberto:** validacao base do regresso a `online`, incluindo ausencia de rebound da carga no clique que recupera conectividade.

**Passos:**

1. Colocar sistema em `offline` com fallback ativo.
2. Confirmar visualmente que a luz começa ligada nesse estado.
3. Restabelecer a infraestrutura validada pelo modo configurado.
4. Fazer um clique que desligue a luz, ou aguardar o próximo ciclo e usar esse clique para desencadear o regresso a `online`.
5. Confirmar que a carga não volta a ligar sozinha durante a mudança para `detached`.
6. Já em `detached`, enviar um `light.turn_on` à lâmpada Zigbee pelo Home Assistant. Registar o resultado do comando e confirmar se a saída continua desligada.
7. Repetir a recuperação com a saída inicialmente desligada em `flip`, de modo que o clique a ligue. Medir o intervalo entre a reposição da alimentação e a disponibilidade da lâmpada. Experimentar o primeiro comando do Home Assistant após `detached` e repetir o comando quando a lâmpada estiver disponível. Registar modelo, firmware, integração Zigbee e tempos observados, respeitando os intervalos de segurança da lâmpada.

**Observar:**

- Em `offline`, o Shelly deve estar em `flip` e o controlo local deve funcionar.
- Depois de a infraestrutura voltar, uma verificação periódica pode confirmar a conectividade antes de o clique mudar o modo do relé.
- Se o clique de recuperação desligar a luz, esse estado físico deve ser preservado durante a mudança para `detached`.
- O log deve mostrar uma mensagem `✅ Conectividade validada` adequada ao modo configurado.
- O log deve mostrar `📡 Verificacao de conectividade concluida: ONLINE`.
- Se houver mudança de modo, o log deve mostrar `🔄 Conectividade alterada: OFFLINE -> ONLINE` e `⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)`.

**PASS:** ambos os cliques de recuperação mudam o modo para `detached` e preservam a saída resultante do clique. Com alimentação, a lâmpada volta a responder ao Home Assistant quando termina o arranque Zigbee.

**FAIL:** a infraestrutura volta, mas o Shelly permanece preso em `flip`, ou o clique que desencadeia a recuperação desliga e volta a ligar a carga no mesmo ciclo.

---

### MAN-07A — Cliques repetidos em online estável não devem reconfigurar `detached`

**Risco coberto:** `HWD-004` no modo `online`.

**Passos:**

1. Com HA online, fazer 3 a 5 cliques mantendo o sistema em `online`, com 2 a 3 segundos entre cada clique.
2. Observar se cada clique volta a produzir logs de reconfiguração `detached`.

**Observar:**

- Deve existir reconfiguração nas transições reais de modo.
- Em `online` já estabilizado, o esperado é não observar reconfigurações repetitivas por cada clique.
- Em cada clique, o log pode mostrar `▶️  Novo comando do interruptor recebido`, `📡 Verificacao de conectividade concluida: ONLINE` e `✅ COMANDO CONCLUIDO - Sistema pronto`.
- O que não deve aparecer repetidamente é `⚙️  A aplicar modo fisico ONLINE: detached (controlo pelo HA)` sem transição real.
- Se o log atual ainda mostrar reconfiguração a cada evento, registar isso como evidência de comportamento por corrigir.

**PASS:** a reconfiguração `detached` só aparece quando existe transição real.

**FAIL:** o sistema volta a reconfigurar `detached` em cada clique, mesmo já estando no modo correto.

---

### MAN-07B — Cliques repetidos em offline estável não devem reconfigurar `flip`

**Risco coberto:** `HWD-004` no modo `offline`.

**Passos:**

1. Forçar a entrada em `offline`.
2. Ja em `offline` estável, fazer 3 a 5 cliques com 2 a 3 segundos entre cada clique.
3. Observar se cada clique volta a produzir logs de reconfiguração `flip`.

**Observar:**

- Deve existir reconfiguração nas transições reais de modo.
- Em `offline` já estabilizado, o esperado é não observar reconfigurações repetitivas por cada clique.
- Em cada clique, o log pode mostrar `▶️  Novo comando do interruptor recebido`, `📡 Verificacao de conectividade concluida: OFFLINE` e `✅ COMANDO CONCLUIDO - Sistema pronto`.
- O que não deve aparecer repetidamente é `⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)` sem transição real.
- Se o log atual ainda mostrar reconfiguração a cada evento, registar isso como evidência de comportamento por corrigir.

**PASS:** a reconfiguração `flip` só aparece quando existe transição real.

**FAIL:** o sistema volta a reconfigurar `flip` em cada clique, mesmo já estando no modo correto.

---

### MAN-08 — Clique durante falha imediata e transição para offline

**Risco coberto:** `HWD-001`, `HWD-002` e `HWD-003`.

**Passos:**

1. Começar online.
2. Introduzir uma falha temporária na verificação de conectividade.
3. Fazer um clique para iniciar a verificação.
4. Confirmar que, à primeira falha, o sistema assume `offline` sem aguardar por novo ciclo de retry.
5. Se quiseres testar reação a novo input, fazer um segundo clique 0.5s a 1.5s depois da transição para `offline`.
6. Observar logs, estado final e tempo de recuperação.

**Observar:**

- O sistema não deve ficar preso sem resposta.
- O log deve mostrar uma falha, por exemplo `❌ Verificacao falhou: Home Assistant indisponivel (erro de ligacao: ...)` ou `❌ Verificacao falhou: resposta HTTP inesperada (codigo: ...)`.
- O log deve mostrar `📡 Verificacao de conectividade concluida: OFFLINE`.
- O log deve mostrar `⚙️  A aplicar modo fisico OFFLINE: flip (controlo direto)`.
- O log não deve mostrar `🔄 Verificacao inconclusiva, nova tentativa dentro de 2s`.
- Se o clique chegar enquanto já existe retry pendente de um check de fundo, esse retry deve ser promovido a fast-fail e resolvido sem nova espera.
- O log não deve sugerir múltiplas conclusões para a mesma falha.
- A primeira falha deve levar diretamente a `OFFLINE`.
- O estado final deve corresponder ao último clique relevante.
- Se não for possível reproduzir de forma controlada a falha temporária, o teste pode ser registado como `SKIP`.

**PASS:** o sistema assume `offline` à primeira falha, mantém coerência e acaba no estado esperado.

**FAIL:** aparece retry, o sistema fica bloqueado, ou o último clique deixa de prevalecer.

### MAN-09 — Validação TLS e latência do primeiro clique

1. Num Shelly Plus 1 de teste, confirmar a ligação a um endpoint HTTPS com certificado válido para o nome configurado. Repetir com a CA integrada e com `user_ca.pem`, nos modos `zha` e `zigbee2mqtt`, e confirmar `detached` depois da verificação.
2. Partir de `detached`. Em ensaios separados, apresentar um certificado expirado, emitido por uma CA não confiável ou emitido para outro nome. Clicar para forçar uma verificação e confirmar que o primeiro clique actua sobre a saída e que o Shelly passa para `flip`. Voltar à configuração válida e confirmar a recuperação para `detached`.
3. Com credenciais fictícias e endpoints de teste, devolver redireccionamentos para HTTP e para outro servidor HTTPS. Confirmar no destino que o Shelly não envia o cabeçalho `Authorization` e no dispositivo que um redireccionamento da verificação não confirma conectividade. Registar o comportamento do firmware antes de aprovar a activação do HTTPS.
4. Medir a latência do pedido com HTTP e HTTPS, incluindo a primeira ligação, e o intervalo do primeiro clique até à mudança da saída quando a validação TLS falha. Registar modelo, firmware, número de repetições, mediana, máximo e cliques perdidos ou duplicados. Respeitar os intervalos de segurança da lâmpada e omitir credenciais dos registos.

**PASS:** ambas as CAs funcionam nas configurações válidas, os certificados inválidos são rejeitados, os destinos dos redireccionamentos não recebem o token e o primeiro clique em falha mantém o controlo local.

## Registo sugerido por teste

- Resultado: `PASS` / `FAIL`
- Data/hora
- Versão/commit do script testado
- Logs relevantes do Shelly
- Observações de UX: atrasos, clique perdido, comportamento inesperado

## Fecho da HWD-005

Para considerar `HWD-005` encerrada neste projeto, a validacao manual deve incluir pelo menos:

- `MAN-02` para confirmar a transicao tecnica para `offline` e registar a UX do clique que a provoca

Interpretacao do resultado:

- se o clique que provoca a ida para `offline` ja tiver efeito util na carga, a tarefa pode ser fechada sem alteracao adicional de logica
- se esse clique continuar a ser "perdido", a tarefa nao deve ser dada como concluida apenas com testes locais; deve abrir follow-up de logica no `ha_watchdog.js` com nova validacao em hardware
