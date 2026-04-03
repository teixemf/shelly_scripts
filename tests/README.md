# Estrutura da pasta `tests`

Para evitar mistura de responsabilidades:

- `tests/specs/`: apenas ficheiros de teste (`*.test.js`)
- `tests/runtime/`: helpers de suporte ao runtime fake (mocks, loaders, utilitários)

Objetivo: manter os cenários de teste separados da lógica que permite correr os testes.
