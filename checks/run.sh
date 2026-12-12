#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s static|t1|t2|lever|install|prepare\n       %s check <name> [path ...]\n' "$0" "$0"
  printf '       %s --prepare-only\n       %s --tier commit|ci [--skip-audit]\n' "$0" "$0"
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
export PYTHONDONTWRITEBYTECODE=1

fixtures_exclude=':(exclude)tests/fixtures/**'
uv_options=()
offline=0
if [[ "${CI_GATE_OFFLINE:-0}" == 1 || "${UV_OFFLINE:-0}" == 1 ]]; then
  offline=1
  export UV_OFFLINE=1
  uv_options=(--offline --no-sync)
fi

t1_tier='not boundary and not deferred'
t2_tier='(boundary or deferred) and not (boundary and deferred)'
deferred_tier='boundary and deferred'
t1_selection=(-m "$t1_tier")
t2_selection=(-m "$t2_tier")
deferred_selection=(-m "$deferred_tier")
bun_deferred_globs=('dashboard/*.deferred.ts' 'dashboard/**/*.deferred.ts')
clickhouse_container=agent-introspection-test-clickhouse
bun_lock_stamp=dashboard/node_modules/.bun-lock.sha256

static_checks=(
  lock_parity
  ruff_format
  ruff
  mypy
  architecture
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
gate_bombadil() { bun run --cwd dashboard test:bombadil "$@"; }

bun_lock_digest() {
  if command -v sha256sum >/dev/null; then
    sha256sum <dashboard/bun.lock
  else
    shasum -a 256 <dashboard/bun.lock
  fi
}

prepare() {
  local bun_lock_digest
  uv sync --locked --dev
  uv lock --check
  bun_lock_digest="$(bun_lock_digest)"
  rm -f "$bun_lock_stamp"
  bun install --cwd dashboard --frozen-lockfile
  printf '%s\n' "$bun_lock_digest" >"$bun_lock_stamp"
}

verify_prepared() {
  local bun_lock_digest
  if ! uv sync --locked --dev --no-install-project --inexact --check --offline; then
    echo 'Python dependencies are out of sync with uv.lock. Run: bash checks/install.sh' >&2
    return 1
  fi
  bun_lock_digest="$(bun_lock_digest)"
  if [[ ! -r "$bun_lock_stamp" || $(<"$bun_lock_stamp") != "$bun_lock_digest" ]]; then
    echo 'Dashboard dependencies are missing or out of sync with dashboard/bun.lock. Run: bash checks/install.sh' >&2
    return 1
  fi
}

prepare_if_online() {
  if ((offline == 0)); then
    prepare
  fi
}

run_static() {
  local name
  for name in "${static_checks[@]}"; do
    "gate_$name"
  done
}

check_dashboard_coverage() {
  # Bun 1.3 applies coverageThreshold per file. Enforce aggregate LCOV counters.
  awk -F: '
    /^(FNF|FNH|LF|LH):/ { total[$1] += $2 }
    END {
      if (!total["FNF"] || !total["LF"]) {
        print "Dashboard coverage report has no function or line counts" > "/dev/stderr"
        exit 1
      }
      functions = 100 * total["FNH"] / total["FNF"]
      lines = 100 * total["LH"] / total["LF"]
      printf "Dashboard coverage: %.2f%% functions (floor 60%%), %.2f%% lines (floor 39%%)\n", functions, lines
      exit (functions < 60 || lines < 39)
    }
  ' "$1"
}

run_covered_tests() (
  local coverage_dir
  coverage_dir="$(mktemp -d)"
  trap 'rm -rf "$coverage_dir"' EXIT
  COVERAGE_FILE="$coverage_dir/.coverage" uv_run pytest -p no:cacheprovider \
    --cov=agent_introspection --cov-report=term:skip-covered --durations=5 "$@"
  bun run --cwd dashboard test --coverage --coverage-reporter=lcov --coverage-dir="$coverage_dir"
  check_dashboard_coverage "$coverage_dir/lcov.info"
)

run_t1() { run_covered_tests "${t1_selection[@]}"; }

run_t2() {
  uv_run pytest -p no:cacheprovider "${t2_selection[@]}" "$@"
  if (($# == 0)); then
    bun test telemetry/
    if [[ "${SKIP_BOMBADIL:-0}" != 1 ]]; then
      # shellcheck disable=SC2119
      gate_bombadil
    fi
  fi
}

staged_changes() { git diff --cached --name-only --no-renames -z --; }

run_affected_t2() {
  local file status=0
  local tests=()
  scan staged_changes
  for file in ${scanned[@]+"${scanned[@]}"}; do
    case "$file" in
      # This test module exercises the check scripts directly.
      tests/checks/test_quality_scripts.py)
        run_t2
        return
        ;;
      tests/*/test_*.py)
        if [[ -f "$file" ]]; then
          tests+=("$file")
        else
          run_t2
          return
        fi
        ;;
      *.md | *.markdown) ;;
      *)
        run_t2
        return
        ;;
    esac
  done
  if ((${#tests[@]})); then
    # Inspect pytest's exit code explicitly for a test file with no T2 cases.
    # shellcheck disable=SC2310
    run_t2 "${tests[@]}" || status=$?
    [[ "$status" == 5 ]] || return "$status"
  fi
}

run_commit() {
  local untracked
  untracked="$(git ls-files --others --exclude-standard)"
  if ! git diff --quiet --ignore-submodules=none -- \
    || [[ -n "$untracked" ]]; then
    echo 'Commit gate requires a staged-only tree. Stage or set aside unstaged and untracked files.' >&2
    return 1
  fi
  run_static
  uv_run python -m checks.budget 120 T1 bash "${BASH_SOURCE[0]}" --run-t1
  SKIP_BOMBADIL=1 run_affected_t2
}

run_ci() {
  run_static
  run_covered_tests -m "not ($deferred_tier)"
  bun test telemetry/
  # shellcheck disable=SC2119
  gate_bombadil
  if ((offline == 0)) && [[ "${1:-}" != --skip-audit ]]; then
    bash checks/audit.sh
  fi
}

start_test_clickhouse() {
  local line image attempt
  line="$(grep '^CLICKHOUSE_IMAGE=' tests/sandbox/control.sh)"
  image="${line#*:-}"
  image="${image%\}}"
  [[ -n "$image" && "$image" != "$line" ]] || {
    echo "tests/sandbox/control.sh names no CLICKHOUSE_IMAGE default" >&2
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

gate_lever_isolation() { uv_run python -m checks.lever_isolation "$@"; }

run_lever() { gate_lever_isolation --repo .; }

run_install() {
  start_test_clickhouse
  uv_run pytest -p no:cacheprovider "${deferred_selection[@]}"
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
  --tier)
    if (($# < 1 || $# > 2)) || [[ "${2:---skip-audit}" != --skip-audit ]]; then
      usage >&2
      exit 2
    fi
    tier="$1"
    shift
    if ((offline == 0)); then
      uv_options=(--locked --no-sync)
    fi
    case "$tier" in
      commit)
        verify_prepared
        run_commit
        ;;
      ci)
        verify_prepared
        uv_run python -m checks.budget 300 CI bash "${BASH_SOURCE[0]}" --run-ci "$@"
        ;;
      *)
        usage >&2
        exit 2
        ;;
    esac
    ;;
  --run-t1 | --run-ci)
    # This worker runs inside the budget supervisor's process group.
    if ((offline == 0)); then
      uv_options=(--locked --no-sync)
    fi
    if [[ "$mode" == --run-t1 ]]; then
      run_t1
    else
      run_ci "$@"
    fi
    ;;
  static | t1 | t2 | lever)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare_if_online
    "run_$mode"
    ;;
  install)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    prepare_if_online
    run_install
    ;;
  prepare | --prepare-only)
    (($# == 0)) || {
      usage >&2
      exit 2
    }
    if ((offline)); then
      echo 'Preparation requires network access. Prepare dependencies before entering offline mode.' >&2
      exit 2
    fi
    prepare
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
