# Bateria de testes manuais (Shelly físico)

Este ficheiro lista cenários que **não** podem ser validados de forma fiável em testes locais, porque dependem do comportamento elétrico/físico do Shelly e da lâmpada Zigbee.

## Pré-condições

- Script `shelly_scripts/ha_watchdog.js` instalado no Shelly Plus 1.
- Interruptor físico ligado ao `input:0`.
- Lâmpada Zigbee ligada através do relay do Shelly.
- Home Assistant e Zigbee2MQTT acessíveis para cenários online.
- Log em tempo real do Shelly disponível para observar mensagens.

## Casos de teste

### MAN-01 — Modo online mantém controlo no HA (`detached`)

1. Garantir HA e Zigbee2MQTT online.
2. Clicar no interruptor.
3. Confirmar no log que o sistema ficou/permaneceu em online.
4. Validar que a lâmpada não perde alimentação física (sem reboot da Zigbee).

**Esperado:** o Shelly usa `detached`; a automação do HA trata do comportamento da luz.

---

### MAN-02 — Queda de HA/Z2M ativa fallback local (`flip`)

1. Com sistema online, desligar HA **ou** simular indisponibilidade do endpoint.
2. Clicar no interruptor.
3. Confirmar transição para offline no log.
4. Testar novo clique físico.

**Esperado:** o Shelly muda para `flip` e o interruptor volta a controlar alimentação localmente.

---

### MAN-03 — Primeiro clique após transição para offline

1. Começar online.
2. Forçar falha de HA/Z2M.
3. Fazer clique que desencadeia a transição para offline.
4. Observar se esse clique já teve efeito esperado na carga.

**Esperado:** não existir “clique perdido” perceptível para o utilizador.

---

### MAN-04 — Janela de inicialização Zigbee

1. Em offline, restaurar alimentação da lâmpada.
2. Nos primeiros segundos, repetir cliques curtos.
3. Observar logs e estabilidade do comportamento.

**Esperado:** bloqueio temporário evita ações instáveis durante arranque Zigbee.

---

### MAN-05 — Cliques rápidos em transição

1. Durante uma transição online↔offline, fazer dois cliques rápidos.
2. Observar o estado final aplicado.

**Esperado:** prevalece o último estado pretendido, sem inconsistências visíveis.

---

### MAN-06 — Recuperação para online após fallback

1. Colocar sistema em offline (fallback ativo).
2. Restabelecer HA/Z2M.
3. Aguardar próximo ciclo de verificação ou clicar no interruptor.

**Esperado:** retorno a `detached`, mantendo comportamento smart sem perder segurança local.

## Registo sugerido por teste

- Resultado: `PASS` / `FAIL`
- Data/hora
- Versão/commit do script testado
- Logs relevantes do Shelly
- Observações de UX (atrasos, clique perdido, comportamento inesperado)
