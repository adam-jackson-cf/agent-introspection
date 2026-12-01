#!/usr/bin/env bash
set -euo pipefail
hook_modes=(static)
case "$1" in
  static | hook)
    uv run tool check
    ;;
  proofs)
    uv run tool validate --root .
    ;;
  *)
    exit 2
    ;;
esac
