#!/usr/bin/env sh
set -eu

docker run --rm -v "$(pwd):/app" -w /app node:22-alpine sh -lc "node --test tests/specs/*.test.js"
