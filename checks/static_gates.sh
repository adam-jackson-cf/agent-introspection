#!/usr/bin/env bash
# Static quality gates and file-scope helpers sourced by checks/run.sh.

fixtures_exclude=':(exclude)tests/fixtures/**'
uv_options=("${uv_options[@]+"${uv_options[@]}"}")

static_checks=(
  lock_parity
  ruff_format
  ruff
  mypy
  architecture
  sql_lint
  sql_schema
  signal_refs
  render_harnesses
  telemetry_bundles
  oxlint
  markdownlint
  prettier
  tsc
  shellcheck
  shfmt
  dashboard_format
  dashboard_build
)

uv_run() { uv run ${uv_options[@]+"${uv_options[@]}"} "$@"; }

tracked() {
  local file
  # shellcheck disable=SC2312
  git ls-files -z -- "$@" "$fixtures_exclude" | while IFS= read -r -d '' file; do
    if [[ -f "$file" && ! -L "$file" ]]; then
      printf '%s\0' "$file"
    fi
  done
}

python_scope() {
  uv_run python -B -m checks.python_scope
}

shell_scope() {
  local file first
  # shellcheck disable=SC2312
  tracked '*' | while IFS= read -r -d '' file; do
    case "${file##*/}" in
      *.sh | *.bash) printf '%s\0' "$file" ;;
      *.*) ;;
      *)
        first=""
        IFS= read -r first <"$file" || true
        if [[ "$first" =~ ^#!.*[/[:space:]](ba|da|k)?sh([[:space:]]|$) ]]; then
          printf '%s\0' "$file"
        fi
        ;;
    esac
  done
}

dashboard_tool() {
  local tool="$1"
  shift
  bun "dashboard/node_modules/.bin/$tool" "$@"
}

scanned=()
scan() {
  scanned=()
  local list file status=0
  list="$(mktemp)"
  "$@" >"$list" || status=$?
  while IFS= read -r -d '' file; do
    scanned+=("$file")
  done <"$list"
  rm -f "$list"
  return "$status"
}

gate_lock_parity() {
  if (($#)); then
    uv_run python -m checks.lock_parity "$@"
  else
    uv_run python -m checks.lock_parity --exclude "$fixtures_exclude" .
  fi
}

gate_ruff_format() {
  local files=("$@")
  ((${#files[@]})) || {
    scan python_scope
    files=("${scanned[@]}")
  }
  uv_run ruff format --check --no-cache "${files[@]}"
}

gate_ruff() {
  local files=("$@")
  ((${#files[@]})) || {
    scan python_scope
    files=("${scanned[@]}")
  }
  uv_run ruff check --no-fix --no-cache "${files[@]}"
}

gate_mypy() {
  uv_run mypy --cache-dir /dev/null "$@"
  if (($# == 0)); then
    local file
    scan tracked '.agents/skills/*/scripts/*.py'
    for file in ${scanned[@]+"${scanned[@]}"}; do
      uv_run mypy --cache-dir /dev/null "$file"
    done
  fi
}

gate_architecture() { uv_run python -m checks.architecture "$@"; }
gate_sql_lint() { uv_run python -m checks.sql_lint "$@"; }
gate_sql_schema() { uv_run python -m checks.sql_schema "$@"; }
gate_signal_refs() { uv_run python -m checks.signal_refs "$@"; }
gate_render_harnesses() { uv_run python checks/render_harnesses.py --check; }
gate_telemetry_bundles() { bun telemetry/build.ts --check; }

gate_oxlint() {
  local files=("$@")
  ((${#files[@]})) || {
    scan tracked '*.ts' '*.tsx' '*.mts' '*.cts'
    files=("${scanned[@]}")
  }
  dashboard_tool oxlint --config oxlint.config.ts --deny-warnings "${files[@]}"
}

gate_markdownlint() {
  local files=("$@")
  ((${#files[@]})) || {
    scan tracked '*.md' '*.markdown'
    files=("${scanned[@]}")
  }
  dashboard_tool markdownlint-cli2 "${files[@]}"
}

gate_prettier() {
  local files=("$@")
  ((${#files[@]})) || {
    scan tracked '*.md' '*.markdown' '*.yml' '*.yaml' '*.ts' '*.tsx' '*.mts' '*.cts'
    files=("${scanned[@]}")
  }
  dashboard_tool prettier --check "${files[@]}"
}

gate_tsc() {
  local files=("$@")
  ((${#files[@]})) || {
    scan tracked '*.ts' '*.tsx' '*.mts' '*.cts'
    files=("${scanned[@]}")
  }
  local project status=0
  project="$(mktemp -d)"
  bun -e 'const { resolve } = require("node:path"); console.log(JSON.stringify({ extends: resolve(process.argv[1]), files: process.argv.slice(2).map((path) => resolve(path)), include: [] }))' \
    tsconfig.json "${files[@]}" >"$project/tsconfig.json"
  bun dashboard/node_modules/.bin/tsc --project "$project/tsconfig.json" || status=$?
  rm -rf "$project"
  return "$status"
}

gate_shellcheck() {
  local files=("$@")
  ((${#files[@]})) || {
    scan shell_scope
    files=("${scanned[@]}")
  }
  uv_run shellcheck --format=gcc "${files[@]}"
}

gate_shfmt() {
  local files=("$@")
  ((${#files[@]})) || {
    scan shell_scope
    files=("${scanned[@]}")
  }
  uv_run shfmt --diff "${files[@]}"
}

gate_dashboard_format() { bun run --cwd dashboard format:check; }
gate_dashboard_build() { bun run --cwd dashboard build; }
# shellcheck disable=SC2120
gate_ui_properties() { bun run --cwd dashboard test:ui-properties "$@"; }

run_static() {
  local name
  for name in "${static_checks[@]}"; do
    "gate_$name"
  done
}
