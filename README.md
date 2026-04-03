# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando Home Assistant e Zigbee2MQTT estao disponiveis
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando HA ou Zigbee2MQTT ficam offline.

## Como correr os testes

Para detalhes completos sobre estrategia, matriz e validacao em hardware, consulta o documento `TESTES.md`.

A forma mais simples de os correr e com:

```bash
make test
```

Esse alvo tenta primeiro usar um Node local compativel com `node --test`; se nao existir, ou se a versao for insuficiente, faz fallback automatico para Docker com Node 22

## Dev Container

Este repositorio inclui configuracao em `.devcontainer/devcontainer.json` para abrir o projeto num container com Node 22, `git` e `ripgrep`.
