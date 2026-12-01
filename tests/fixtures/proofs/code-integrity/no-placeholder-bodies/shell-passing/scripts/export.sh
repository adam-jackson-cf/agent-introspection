#!/usr/bin/env bash
set -euo pipefail

export_report() {
  printf '%s\n' "$1" >"$2"
}

export_report "$@"
