#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
uv audit --locked --preview-features audit-command
bun audit --cwd dashboard
