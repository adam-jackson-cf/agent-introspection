#!/usr/bin/env bash
# Preparation and tier execution helpers sourced by checks/run.sh.

offline="${offline:-0}"
scanned=("${scanned[@]+"${scanned[@]}"}")
bun_deferred_globs=('dashboard/*.deferred.ts' 'dashboard/**/*.deferred.ts' 'packages/*.deferred.ts' 'packages/**/*.deferred.ts')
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
  digest="$(bun_lock_digest)"
  rm -f "$bun_lock_stamp"
  bun install --cwd dashboard --frozen-lockfile
  bun telemetry/build.ts
  printf '%s\n' "$digest" >"$bun_lock_stamp"
}

verify_prepared() {
  local digest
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

run_t1() (
  # Clear hook-injected GIT_* variables so git commands in tests discover repos from cwd.
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
  local coverage_dir
  coverage_dir="$(mktemp -d)"
  trap 'rm -rf "$coverage_dir"' EXIT
  bun test packages/ migration/ checks/
  bun run --cwd dashboard test --coverage --coverage-reporter=lcov --coverage-dir="$coverage_dir"
  check_dashboard_coverage "$coverage_dir/lcov.info"
)

run_t2() {
  bun test telemetry/
  if [[ "${SKIP_UI_PROPERTIES:-0}" != 1 ]]; then
    # shellcheck disable=SC2119
    gate_ui_properties
  fi
}

staged_changes() { git diff --cached --name-only --no-renames -z --; }

run_affected_t2() {
  local file
  scan staged_changes
  for file in ${scanned[@]+"${scanned[@]}"}; do
    case "$file" in
      *.md | *.markdown) ;;
      *)
        run_t2
        return
        ;;
    esac
  done
}

run_edit() {
  run_static
  bun checks/budget.ts 120 T1 bash "${run_script:-checks/run.sh}" --run-t1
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
  bun checks/budget.ts 120 T1 bash "${run_script:-checks/run.sh}" --run-t1
  SKIP_UI_PROPERTIES=1 run_affected_t2
}

run_ci() {
  run_static
  run_t1
  bun test telemetry/
  bun checks/clickhouse_local_smoke.ts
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

gate_lever_isolation() { bun checks/lever_isolation.ts "$@"; }

run_lever() { gate_lever_isolation --repo .; }

run_install() {
  start_test_clickhouse
  scan tracked "${bun_deferred_globs[@]}"
  if ((${#scanned[@]} == 0)); then
    echo 'No deferred dashboard tests found' >&2
    return 1
  fi
  bun test --timeout 180000 "${scanned[@]/#/./}"
}
