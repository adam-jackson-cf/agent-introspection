#!/usr/bin/env bash
# Static quality gates and file-scope helpers sourced by checks/run.sh.

fixtures_exclude=':(exclude)tests/fixtures/**'

static_checks=(
  lock_parity
  architecture
  sql_lint
  sql_schema
  signal_refs
  render_harnesses
  telemetry_bundles
  cli_bundle
  oxlint
  markdownlint
  prettier
  tsc
  shellcheck
  shfmt
  dashboard_format
  dashboard_build
)

tracked() {
  local file
  # shellcheck disable=SC2312
  git ls-files -z -- "$@" "$fixtures_exclude" | while IFS= read -r -d '' file; do
    if [[ -f "$file" && ! -L "$file" ]]; then
      printf '%s\0' "$file"
    fi
  done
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
    bun checks/lock_parity.ts "$@"
  else
    bun checks/lock_parity.ts --exclude "$fixtures_exclude" .
  fi
}

gate_architecture() { bun checks/architecture.ts "$@"; }
gate_sql_lint() { bun checks/sql_lint.ts "$@"; }
gate_sql_schema() { bun checks/sql_schema.ts "$@"; }
gate_signal_refs() { bun checks/signal_refs.ts "$@"; }
gate_render_harnesses() { bun checks/render_harnesses.ts --check; }
gate_telemetry_bundles() { bun telemetry/build.ts --check; }
gate_cli_bundle() { bun packages/cli/build.ts; }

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
  if ! command -v shellcheck >/dev/null 2>&1; then
    echo 'shellcheck not installed; skipping shellcheck gate' >&2
    return 0
  fi
  local files=("$@")
  ((${#files[@]})) || {
    scan shell_scope
    files=("${scanned[@]}")
  }
  shellcheck --format=gcc "${files[@]}"
}

gate_shfmt() {
  if ! command -v shfmt >/dev/null 2>&1; then
    echo 'shfmt not installed; skipping shfmt gate' >&2
    return 0
  fi
  local files=("$@")
  ((${#files[@]})) || {
    scan shell_scope
    files=("${scanned[@]}")
  }
  shfmt --diff "${files[@]}"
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
