.PHONY: test

TEST_SPECS_DIR := tests/specs
TEST_SUPPORT_DIR := tests/runtime
MIN_NODE_MAJOR := 18

test:
	@test -d "$(TEST_SPECS_DIR)" || { \
		echo "Erro: diretoria '$(TEST_SPECS_DIR)' nao encontrada."; \
		exit 1; \
	}
	@test -d "$(TEST_SUPPORT_DIR)" || { \
		echo "Erro: diretoria '$(TEST_SUPPORT_DIR)' nao encontrada."; \
		exit 1; \
	}
	@find "$(TEST_SPECS_DIR)" -maxdepth 1 -name "*.test.js" | grep -q . || { \
		echo "Erro: nao existem ficheiros '*.test.js' em $(TEST_SPECS_DIR)."; \
		exit 1; \
	}
	@if command -v node >/dev/null 2>&1 && node -e "process.exit(Number(process.versions.node.split('.')[0] < $(MIN_NODE_MAJOR)))"; then \
		echo "A correr testes localmente com Node $$(node -p 'process.versions.node')"; \
		./scripts/test-node.sh; \
	elif command -v docker >/dev/null 2>&1; then \
		echo "Node local indisponivel ou incompatível; a correr testes em Docker."; \
		./scripts/test-in-docker.sh; \
	else \
		echo "Erro: e necessario Node >= $(MIN_NODE_MAJOR) ou Docker para correr os testes."; \
		exit 1; \
	fi
