#!/usr/bin/env bash
set -euo pipefail
hook_modes=(static t1 t2)
t1_tier='not boundary and not deferred'
t2_tier='(boundary or deferred) and not (boundary and deferred)'
deferred_tier='boundary and deferred'
case "$1" in
  static | hook)
    uv run tool check
    ;;
  t1)
    uv run pytest -m "$t1_tier"
    ;;
  t2)
    uv run pytest -m "$t2_tier"
    ;;
  install)
    uv run pytest -m "$deferred_tier"
    ;;
  proofs)
    uv run tool validate --root .
    ;;
  *)
    exit 2
    ;;
esac
