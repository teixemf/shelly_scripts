# `ha_watchdog.js` TODO

Backlog ativo do script Shelly. Esta lista deve refletir apenas trabalho ainda em aberto e nao servir de historico.

## Prioridades

- `P0`: risco funcional direto no fallback local ou na coerencia do fluxo assincrono.
- `P1`: simplificacao com impacto real em custo de execucao ou manutencao.
- `P2`: limpeza tecnica e observabilidade futura.

## P1 - Simplificacao apos estabilizar P0

### HWD-102 - Rever `Switch.Set` redundante em `online`

- Problema: fora do caminho de recuperacao por fallback, o ramo `online` continua a forcar `Switch.Set(on=true)`.
- Fecho esperado: reduzir RPCs desnecessarias sem perder a garantia de alimentacao da lampada em `detached`.

## P2 - Limpeza tecnica

### HWD-201 - Trocar locais imutaveis para `const`

- Fecho esperado: reduzir reatribuicoes acidentais sem mexer no comportamento.

### HWD-202 - Consolidar estados de modo

- Fecho esperado: substituir strings hardcoded de modo por constantes centralizadas.

### HWD-203 - Adicionar controlo de verbosidade aos logs

- Fecho esperado: manter logs essenciais em producao e detalhados apenas quando necessario.

### HWD-204 - Rever placeholders de configuracao sensivel

- Fecho esperado: garantir que os comentarios da configuracao continuam corretos, neutros e sem ambiguidade.
