#!/usr/bin/env sh
set -eu

FORCE_COLOR=1 node --test --test-reporter=spec tests/specs/*.test.js
