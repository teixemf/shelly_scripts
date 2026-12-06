# AGENTS.md

## Objetivo do projeto

Este repositório contém um script Shelly que implementa um sistema de fallback para um interruptor físico que controla uma luz Zigbee.

Comportamento esperado:
- Quando Home Assistant e Zigbee2MQTT estão disponíveis, o Shelly deve operar em modo `detached` para que o HA trate da automação.
- Quando Home Assistant ou Zigbee2MQTT falham, o Shelly deve mudar para `flip` para que o interruptor físico volte a controlar a alimentação da luz diretamente.
- O objetivo principal é preservar controlo local funcional sem perder a experiência "smart" quando a infraestrutura está online.
- Apenas usar linguagem portuguesa de Portugal.

## Referências do agente

Para padrões de implementação e exemplos, consultar primeiro a documentação
oficial Shelly Script Gen2+ versão 1.0 e, quando for útil comparar soluções,
o repositório oficial `ALLTERCO/shelly-script-examples`. Este repositório
mantém também um `AGENTS.md` especializado; usar essas orientações apenas como
referência, sem importar regras para Gen1/Gen3 que contrariem a compatibilidade
e as proteções definidas neste projeto.

- Documentação: https://shelly-api-docs.shelly.cloud/gen2/
- Exemplos e orientações upstream: https://github.com/ALLTERCO/shelly-script-examples

## Intenção funcional importante

Ao alterar este projeto, preservar estas ideias:
- O utilizador deve conseguir usar o interruptor mesmo quando HA/Zigbee2MQTT estão offline.
- O script deve evitar operações desnecessárias em hardware embebido.
- Escritas persistentes repetidas devem ser minimizadas.
- Mudanças no fluxo de cliques devem ser tratadas com cuidado, porque há proteção contra eventos duplicados, comandos pendentes e período de inicialização Zigbee.

## Regras para alterações

- Não alterar a lógica de fallback `online <-> offline` sem explicar claramente a razão.
- Não remover proteções relacionadas com `zigbee_initializing`, `is_processing`, `pending_state` ou estados duplicados sem validar o impacto.
- Preferir alterações pequenas e explícitas em vez de refactors amplos.
- Se houver alteração de comportamento, documentar de forma breve o que mudou.

## Compatibilidade Shelly Script

- Guiar alterações apenas pela documentação Shelly Script Gen2+ versão `1.0`, que descreve um runtime baseado em Espruino modificado.
- Assumir como suportados os elementos explicitamente documentados em `1.0`, incluindo `let` e `var`; `const` aparece em exemplos oficiais, por isso pode ser usado para bindings imutáveis com validação em dispositivo físico quando houver dúvida.
- Evitar introduzir `Promises`, `async/await`, classes ES6 e código que dependa de hoisting; privilegiar APIs por callback como `Shelly.call()` e `Timer.set()`.
- Respeitar os limites de recursos documentados: no máximo 5 timers, 5 subscrições de eventos, 5 subscrições de estado e 5 RPC calls por script.
- Em strings, UTF-8 no ficheiro é aceitável, mas escapes `\u...` não são suportados; usar texto UTF-8 directo ou `\xHH` quando fizer sentido.

## Comunicação esperada do agente

- Sempre que o código for alterado, sugerir uma commit message no fim da resposta.
- Explicar de forma curta o que foi mudado e que risco funcional existe, se existir.
- Quando houver dúvida sobre comportamento real do hardware, assinalar que a validação em dispositivo físico pode ser necessária.

## Sugestão de documentação

Informação para humanos deve viver sobretudo no `README.md`.
Este ficheiro serve principalmente para dar contexto e guardrails a agentes de código.
