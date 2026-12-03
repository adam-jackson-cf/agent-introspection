#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
bash scripts/run-ci-quality-gates.sh --prepare-only
git config --local core.hooksPath .githooks
