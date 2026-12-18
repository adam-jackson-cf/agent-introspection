#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

bun run --cwd dashboard format

format_files=()
file_list="$(mktemp)"
git ls-files -z -- '*.ts' '*.tsx' '*.mts' '*.cts' '*.md' '*.markdown' '*.yml' '*.yaml' ':(exclude)tests/fixtures/**' >"$file_list"
while IFS= read -r -d '' file; do
  if [[ -f "$file" && ! -L "$file" ]]; then
    format_files+=("$file")
  fi
done <"$file_list"
rm -f "$file_list"

if ((${#format_files[@]})); then
  bun dashboard/node_modules/.bin/prettier --write "${format_files[@]}"
fi
