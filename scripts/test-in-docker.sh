#!/usr/bin/env sh
set -eu

docker run --rm -e FORCE_COLOR=1 -v "$(pwd):/app" -w /app node:22-alpine sh -lc "node --test --test-reporter=spec tests/specs/*.test.js"
