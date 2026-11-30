#!/usr/bin/env bash
set -euo pipefail

endpoint=http://127.0.0.1:4318
if [[ -n "${PYTEST_CURRENT_TEST:-}" ]]; then
  endpoint=http://127.0.0.1:1
fi
printf '%s\n' "$endpoint"
