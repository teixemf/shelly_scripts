# `ha_watchdog.js` TODO

Backlog ativo do script Shelly. Esta lista deve refletir apenas trabalho ainda em aberto e nao servir de historico.

## Prioridades

- `P0`: risco funcional direto no fallback local ou na coerencia do fluxo assincrono.
- `P1`: simplificacao com impacto real em custo de execucao ou manutencao.
- `P2`: limpeza tecnica e observabilidade futura.

## P0 - Fluxo de transicao

### HWD-003 - Consolidar o ciclo de check com retry interativo

- Estado atual: o ciclo partilhado de verificacao ja promove um retry pendente para fast-fail quando chega um clique.
- Falta fechar: validar em hardware se nao existe nenhum timing real em que o retry antigo ainda consiga interferir na UX do clique.
- Fecho esperado: uma falha observada num ciclo que ja recebeu clique conclui `OFFLINE` logo nessa falha, sem nova espera de 2s.

### HWD-005 - Fechar o primeiro clique util na entrada em `offline`

- Estado atual: a transicao para `flip` ja le o estado atual da carga e reaplica explicitamente o estado final esperado, em vez de depender de `Switch.Toggle`.
- Falta fechar: confirmar em Shelly fisico que a ordem `GetStatus -> SetConfig -> Set` produz sempre o efeito util esperado no primeiro clique.
- Fecho esperado: o clique que deteta a queda de HA/Z2M aplica logo o efeito fisico esperado na carga.

### HWD-006 - Evitar rebound da carga no regresso a `online`

- Estado atual: o clique que recupera conectividade preserva o estado fisico atual da carga e arma uma guarda curta para o mesmo edge.
- Falta fechar: validar em hardware se nao existe nenhum edge adicional do input durante a troca para `detached`.
- Fecho esperado: um clique `OFF` que devolve `online` nao pode desligar e voltar a ligar a carga no mesmo ciclo.

## P1 - Simplificacao apos estabilizar P0

### HWD-101 - Remover `offline_mode_since` se continuar sem uso

- Problema: a variavel foi removida da logica funcional, mas convem confirmar que nao faz falta para diagnostico futuro antes de considerar a limpeza fechada.
- Fecho esperado: nenhuma dependencia restante deste estado no codigo ou na documentacao.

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
