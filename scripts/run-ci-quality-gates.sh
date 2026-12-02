#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s static|t1|t2|lever|install|hook|prepare\n       %s check <name> [path ...]\n' "$0" "$0"
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
export PYTHONDONTWRITEBYTECODE=1

fixtures_exclude=':(exclude)tests/fixtures/**'

hook_modes=(static t1 t2)
t1_tier='not boundary and not deferred'
t2_tier='(boundary or deferred) and not (boundary and deferred)'
deferred_tier='boundary and deferred'
t1_selection=(-m "$t1_tier")
t2_selection=(-m "$t2_tier")
deferred_selection=(-m "$deferred_tier")
bun_deferred_globs=('dashboard/*.deferred.ts' 'dashboard/**/*.deferred.ts')
clickhouse_container=agent-introspection-test-clickhouse

static_checks=(
  lock_parity
  ruff_format
  ruff
  mypy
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
  git ls-files -z -- "$@" "$fixtures_exclude" | while IFS= read -r -d '' file; do
    if [[ -f "$file" && ! -L "$file" ]]; then
      printf '%s\0' "$file"
    fi
  done
}

python_scope() {
  uv run python -B -m gates.python_quality.scope
}

shell_scope() {
  local file first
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
    uv run python -m gates.dependency.lock_parity "$@"
  else
    uv run python -m gates.dependency.lock_parity --exclude "$fixtures_exclude" .
  fi
}
gate_ruff_format() {
  local files=("$@")
  ((${#files[@]})) || {
    scan python_scope
    files=("${scanned[@]}")
  }
  uv run ruff format --check --no-cache "${files[@]}"
}

gate_ruff() {
  local files=("$@")
  ((${#files[@]})) || {
    scan python_scope
    files=("${scanned[@]}")
  }
  uv run ruff check --no-fix --no-cache "${files[@]}"
}

gate_mypy() {
  uv run mypy --cache-dir /dev/null "$@"
  if (($# == 0)); then
    local file
    scan tracked '.agents/skills/*/scripts/*.py'
    for file in ${scanned[@]+"${scanned[@]}"}; do
      uv run mypy --cache-dir /dev/null "$file"
    done
  fi
}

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
  bunx --bun markdownlint-cli2@0.23.2 "${files[@]}"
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
  uv run shellcheck --format=gcc "${files[@]}"
}

gate_shfmt() {
  local files=("$@")
  ((${#files[@]})) || {
    scan shell_scope
    files=("${scanned[@]}")
  }
  uv run shfmt --diff "${files[@]}"
}

gate_dashboard_format() { bun run --cwd dashboard format:check; }
gate_dashboard_build() { bun run --cwd dashboard build; }

prepare() {
  uv sync --locked --dev
  uv lock --check
  uv run pre-commit install
  bun install --cwd dashboard --frozen-lockfile
}

run_static() {
  local name
  for name in "${static_checks[@]}"; do
    "gate_$name"
  done
}

run_t1() (
  local coverage_dir
  coverage_dir="$(mktemp -d)"
  trap 'rm -rf "$coverage_dir"' EXIT
  COVERAGE_FILE="$coverage_dir/.coverage" uv run pytest -p no:cacheprovider \
    --cov=agent_introspection --cov-report= "${t1_selection[@]}"
  bun run --cwd dashboard test
)

run_t2() {
  uv run pytest -p no:cacheprovider "${t2_selection[@]}"
}

start_test_clickhouse() {
  local line image attempt
  line="$(grep '^CLICKHOUSE_IMAGE=' scripts/sandbox/control.sh)"
  image="${line#*:-}"
  image="${image%\}}"
  [[ -n "$image" && "$image" != "$line" ]] || {
    echo "scripts/sandbox/control.sh names no CLICKHOUSE_IMAGE default" >&2
    return 1
  }
  docker rm -f "$clickhouse_container" >/dev/null 2>&1 || true
  docker run -d --rm --name "$clickhouse_container" -e CLICKHOUSE_SKIP_USER_SETUP=1 "$image" >/dev/null
  trap 'docker rm -f "$clickhouse_container" >/dev/null 2>&1' EXIT
  for attempt in $(seq 60); do
    docker exec "$clickhouse_container" clickhouse-client --query 'SELECT 1' >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$clickhouse_container" clickhouse-client --query 'SELECT 1' >/dev/null || {
    echo "the test ClickHouse did not start after $attempt attempts; see: docker logs $clickhouse_container" >&2
    return 1
  }
  export AGENT_INTROSPECTION_TEST_CLICKHOUSE="$clickhouse_container"
}

gate_lever_isolation() { uv run python -m gates.lever_isolation "$@"; }

run_lever() { gate_lever_isolation --repo .; }

run_install() {
  start_test_clickhouse
  uv run pytest -p no:cacheprovider "${deferred_selection[@]}"
  scan tracked "${bun_deferred_globs[@]}"
  if ((${#scanned[@]} == 0)); then
    echo 'No deferred dashboard tests found' >&2
    return 1
  fi
  bun test "${scanned[@]/#/./}"
}

(($#)) || {
  usage >&2
  exit 2
}
mode="$1"
shift
case "$mode" in
  static | t1 | t2 | lever)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare
    "run_$mode"
    ;;
  install)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare
    run_install
    ;;
  prepare)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare
    ;;
  hook)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare
    for mode in "${hook_modes[@]}"; do
      "run_$mode"
    done
    ;;
  check)
    (($#)) || {
      usage >&2
      exit 2
    }
    name="$1"
    shift
    if ! declare -F "gate_$name" >/dev/null; then
      printf 'Unknown check: %s\n' "$name" >&2
      exit 2
    fi
    "gate_$name" "$@"
    ;;
  -h | --help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
