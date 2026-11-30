#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

python_files=()
python_list="$(mktemp)"
uv run python -m gates.python_quality.scope >"$python_list"
while IFS= read -r -d '' file; do
  python_files+=("$file")
done <"$python_list"
rm -f "$python_list"

uv run ruff format --force-exclude "${python_files[@]}"
uv run ruff check --fix --force-exclude "${python_files[@]}"
bun run --cwd dashboard format

typescript_files=()
typescript_list="$(mktemp)"
git ls-files -z -- '*.ts' '*.tsx' '*.mts' '*.cts' ':(exclude)tests/fixtures/**' >"$typescript_list"
while IFS= read -r -d '' file; do
  typescript_files+=("$file")
done <"$typescript_list"
rm -f "$typescript_list"
if ((${#typescript_files[@]})); then
  bun dashboard/node_modules/.bin/prettier --write "${typescript_files[@]}"
fi
