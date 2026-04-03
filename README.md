# Shelly Smart Switch Fallback

Este repositorio contem um script Shelly que alterna entre:

- `detached` quando Home Assistant e Zigbee2MQTT estao disponiveis
- `flip` quando a infraestrutura smart falha, devolvendo controlo local ao interruptor

O objetivo e preservar uma boa experiencia smart sem perder funcionamento local quando HA ou Zigbee2MQTT ficam offline.

## Como correr os testes

Para detalhes completos sobre estrategia, matriz e validacao em hardware, consulta o documento `TESTES.md`.

### Testes locais (Node)

```bash
node --test test/*.test.js
```

### No Dev Container

```bash
./scripts/test-node.sh
```

### Sem instalar Node no host (Docker)

```bash
./scripts/test-in-docker.sh
```
