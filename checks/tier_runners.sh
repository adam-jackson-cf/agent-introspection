#!/usr/bin/env bash
# Preparation and tier execution helpers sourced by checks/run.sh.

offline="${offline:-0}"
scanned=("${scanned[@]+"${scanned[@]}"}")
t1_tier='not boundary and not deferred'
t2_tier='(boundary or deferred) and not (boundary and deferred)'
deferred_tier='boundary and deferred'
t1_selection=(-m "$t1_tier")
t2_selection=(-m "$t2_tier")
deferred_selection=(-m "$deferred_tier")
bun_deferred_globs=('dashboard/*.deferred.ts' 'dashboard/**/*.deferred.ts')
clickhouse_container=agent-introspection-test-clickhouse
bun_lock_stamp=dashboard/node_modules/.bun-lock.sha256

bun_lock_digest() {
  if command -v sha256sum >/dev/null; then
    sha256sum <dashboard/bun.lock
  else
    shasum -a 256 <dashboard/bun.lock
  fi
}

prepare() {
  local digest
  uv sync --locked --dev
  uv lock --check
  digest="$(bun_lock_digest)"
  rm -f "$bun_lock_stamp"
  bun install --cwd dashboard --frozen-lockfile
  printf '%s\n' "$digest" >"$bun_lock_stamp"
}

verify_prepared() {
  local digest
  if ! uv sync --locked --dev --no-install-project --inexact --check --offline; then
    echo 'Python dependencies are out of sync with uv.lock. Run: bash checks/install.sh' >&2
    return 1
  fi
  digest="$(bun_lock_digest)"
  if [[ ! -r "$bun_lock_stamp" || $(<"$bun_lock_stamp") != "$digest" ]]; then
    echo 'Dashboard dependencies are missing or out of sync with dashboard/bun.lock. Run: bash checks/install.sh' >&2
    return 1
  fi
}

prepare_if_online() {
  if ((offline == 0)); then
    prepare
  fi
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
      printf "Dashboard coverage: %.2f%% functions (floor 74%%), %.2f%% lines (floor 84%%)\n", functions, lines
      exit (functions < 74 || lines < 84)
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

run_t1() {
  run_covered_tests "${t1_selection[@]}"
  bun test --pass-with-no-tests --test-name-pattern __never_matches__ \
    ./dashboard/server/pipeline.deferred.ts \
    ./dashboard/server/reconciliation.deferred.ts
}

run_t2() {
  uv_run pytest -p no:cacheprovider "${t2_selection[@]}" "$@"
  if (($# == 0)); then
    bun test telemetry/
    if [[ "${SKIP_UI_PROPERTIES:-0}" != 1 ]]; then
      # shellcheck disable=SC2119
      gate_ui_properties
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

run_edit() {
  run_static
  uv_run python -m checks.budget 120 T1 bash "${run_script:-checks/run.sh}" --run-t1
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
  uv_run python -m checks.budget 120 T1 bash "${run_script:-checks/run.sh}" --run-t1
  SKIP_UI_PROPERTIES=1 run_affected_t2
}

run_ci() {
  run_static
  run_covered_tests -m "not ($deferred_tier)"
  bun test telemetry/
  uv_run python -m checks.clickhouse_local_smoke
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
  bun test --timeout 180000 "${scanned[@]/#/./}"
}
