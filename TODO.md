# `ha_watchdog.js` TODO

Backlog ativo do script Shelly. Esta lista deve refletir apenas trabalho ainda em aberto e nao servir de historico.

## Prioridades

- `P0`: risco funcional direto no fallback local ou na coerencia do fluxo assincrono.
- `P1`: simplificacao com impacto real em custo de execucao ou manutencao.
- `P2`: limpeza tecnica e observabilidade futura.

## Itens em aberto

### P0

- Tratar falhas em chamadas RPC criticas antes de atualizar estado interno.
  Hoje o script assume sucesso em chamadas RPC criticas e atualiza estado interno mesmo que o Shelly falhe a operacao, em `ha_watchdog.js:265`, `ha_watchdog.js:275` e `ha_watchdog.js:296`.
  `Switch.Set` e `Switch.SetConfig` ignoram `error_code`; se uma destas chamadas falhar, `current_mode` pode ficar incorreto e o script passa a evitar reconfiguracoes futuras porque "acredita" ja estar no modo certo.
  Esta deve ser a primeira melhoria a tratar.

### P1

- Evitar reconfiguracao persistente desnecessaria no arranque.
  No arranque ha sempre uma reconfiguracao persistente porque `current_mode` comeca em `unknown` e nunca e reconciliado com a configuracao real do dispositivo antes de escrever, em `ha_watchdog.js:59` e `ha_watchdog.js:338`.
  Isto contraria um pouco o objetivo de minimizar escritas persistentes em hardware embebido.
  Uma melhoria limpa seria ler `Switch.GetConfig` no arranque e so chamar `Switch.SetConfig` se o `in_mode` real nao estiver ja alinhado.

- Tornar o retry de checks de fundo mais uniforme para respostas inconclusivas.
  Respostas `200` com JSON invalido ou payload inesperado entram logo em `offline` sem retry de fundo, em `ha_watchdog.js:123`.
  Hoje so ha retry para erro de ligacao e HTTP inesperado.
  Se o HA responder com corpo truncado ou estado malformado por uma condicao transitoria, o script pode fazer fallback cedo demais.
  A melhoria aqui e tratar esses casos como "inconclusivos" e reaproveitar o retry ja existente.

### P2

- Validar a decisao de forcar `Switch.Set(on: true)` no arranque quando fica `online`.
  O arranque em modo `online` forca sempre `Switch.Set(on: true)` em `ha_watchdog.js:350`.
  Percebe-se a intencao de manter a lampada sempre alimentada quando o sistema smart esta disponivel, mas este comportamento pode religar fisicamente a carga apos reboot do script mesmo que o contexto anterior fosse outro.
  Pode estar certo para este projeto, mas merece validacao em dispositivo fisico porque e uma decisao de UX importante.
