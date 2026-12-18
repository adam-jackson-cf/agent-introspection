#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
bash checks/run.sh --prepare-only
git_dir="$(git rev-parse --git-dir)"
common_dir="$(git rev-parse --git-common-dir)"
if [[ "$git_dir" != "$common_dir" ]]; then
  git config --local extensions.worktreeConfig true
  git config --worktree core.hooksPath .githooks
elif [[ "$(git config --type=bool --get extensions.worktreeConfig 2>/dev/null || true)" == true ]]; then
  git config --worktree core.hooksPath .githooks
else
  git config --local core.hooksPath .githooks
fi
