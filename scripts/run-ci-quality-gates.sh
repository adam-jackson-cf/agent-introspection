#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s static|t1|t2|lever|install|proofs|hook|prepare\n       %s check <name> [path ...]\n' "$0" "$0"
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
export PYTHONDONTWRITEBYTECODE=1

fixtures_exclude=':(exclude)tests/fixtures/**'
diff_event=--merge-base

hook_modes=(static t1 t2)
t1_tier='not boundary and not deferred'
t2_tier='(boundary or deferred) and not (boundary and deferred)'
deferred_tier='boundary and deferred'
t1_selection=(-m "$t1_tier")
t2_selection=(-m "$t2_tier")
deferred_selection=(-m "$deferred_tier")
bun_deferred_globs=('dashboard/*.deferred.ts' 'dashboard/**/*.deferred.ts')
clickhouse_container=agent-introspection-test-clickhouse
junit_options=(-p no:cacheprovider -o junit_family=xunit1)
collect_timeout_seconds=300
report_dir=""
t1_started=""

static_checks=(
  gate_parity
  lock_parity
  skill_metadata
  subprocess_timeouts
  test_placement
  test_mocking
  test_tiers
  dependency_audit
  ruff_format
  ruff
  mypy
  python_suppressions
  python_quality
  python_scalability
  python_fanout
  code_integrity
  oxlint
  markdownlint
  prettier
  typescript_limits
  tsc
  shellcheck
  shfmt
  dashboard_format
  dashboard_build
  structure
  failure_propagation
  test_growth
  coverage_ratchet
  identity_artefacts
  golden_changes
  verification_surface
  production_test_hooks
  test_evasion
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

gate_gate_parity() { uv run python -m gates.proof.gate_parity "${1:-.}"; }
gate_lock_parity() {
  if (($#)); then
    uv run python -m gates.dependency.lock_parity "$@"
  else
    uv run python -m gates.dependency.lock_parity --exclude "$fixtures_exclude" .
  fi
}
gate_skill_metadata() {
  uv run python -m gates.proof.skill_metadata --schema .agents/skill-metadata.schema.json "$@"
}
gate_subprocess_timeouts() { uv run python -m gates.test_evidence.subprocess_timeouts "$@"; }
gate_dependency_audit() {
  uv run python -m gates.dependency.audit --exceptions .github/dependency-audit-exceptions.json "$@"
}

gate_structure() {
  if (($#)); then
    uv run python -B -m gates.structure.judge "$@"
  else
    uv run python -B -m gates.structure.judge "$diff_event"
  fi
}

gate_test_mocking() { uv run python -B -m gates.test_evidence.mocking "$@"; }
gate_production_test_hooks() { uv run python -B -m gates.test_evidence.production_test_hooks "$@"; }
gate_test_tiers() {
  local args=("$@") file
  ((${#args[@]})) || {
    args=(--proofs proofs.toml)
    scan tracked "${bun_deferred_globs[@]}"
    for file in ${scanned[@]+"${scanned[@]}"}; do
      args+=(--deferred-file "$file")
    done
  }
  uv run python -B -m gates.test_evidence.tiers --tier "t1=$t1_tier" --tier "t2=$t2_tier" \
    --tier "deferred=$deferred_tier" "${args[@]}"
}

gate_test_placement() {
  if (($#)); then
    uv run python -B -m gates.test_evidence.placement "$@"
  else
    uv run python -B -m gates.test_evidence.placement "$diff_event"
  fi
}

gate_test_evasion() {
  if (($#)); then
    uv run python -B -m gates.test_evidence.evasion "$@"
  else
    uv run python -B -m gates.test_evidence.evasion "$diff_event"
  fi
}

pytest_tier() {
  local selector="$1"
  shift
  uv run pytest -p no:cacheprovider -m "$selector" "$@"
}

gate_t1_isolation() { pytest_tier "$t1_tier" "$@"; }
gate_user_data_guard() { uv run pytest -p no:cacheprovider "$@"; }

gate_bun_t1_isolation() {
  (($#)) || {
    bun run --cwd dashboard test
    return
  }
  local files=()
  local file
  for file in "$@"; do
    [[ "$file" == /* ]] || file="$repo_root/$file"
    files+=("$file")
  done
  (cd dashboard && bun test "${files[@]}")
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

gate_mypy() { uv run python -B -m gates.python_quality.type_check "$@"; }
gate_python_suppressions() { uv run python -B -m gates.python_quality.suppressions "$@"; }
gate_python_quality() { PYTHONDONTWRITEBYTECODE=1 uv run python -B -m gates.python_quality.code_rules "$@"; }
gate_python_scalability() { PYTHONDONTWRITEBYTECODE=1 uv run python -B -m gates.python_quality.scalability "$@"; }
gate_python_fanout() { PYTHONDONTWRITEBYTECODE=1 uv run python -B -m gates.python_quality.fanout "$@"; }

gate_code_integrity() {
  if (($#)); then
    uv run python -m gates.code_integrity.scan "$@"
  else
    uv run python -m gates.code_integrity.scan --all -- "$fixtures_exclude"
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

gate_typescript_limits() { bun gates/code_integrity/typescript_limits.ts "$@"; }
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

diff_check() {
  local module=$1
  shift
  if (($#)); then
    uv run python -m "gates.test_evidence.$module" "$@"
  else
    uv run python -m "gates.test_evidence.$module" --repo . "$diff_event"
  fi
}

gate_failure_propagation() {
  uv run python -m gates.proof.failure_propagation "${1:-scripts/run-ci-quality-gates.sh}" \
    static t1 t2 hook
}

gate_test_run() { uv run python -m gates.test_evidence.run_check "$@"; }
gate_test_budget() { uv run python -m gates.test_evidence.budget "$@"; }
gate_test_growth() { diff_check growth "$@"; }
gate_coverage_ratchet() { diff_check coverage_ratchet "$@"; }
gate_identity_artefacts() { diff_check identity_artefacts "$@"; }
gate_golden_changes() { diff_check golden_changes "$@"; }
gate_verification_surface() { uv run python -m gates.test_evidence.verification_surface "$@"; }
gate_lever_isolation() { uv run python -m gates.test_evidence.lever_isolation "$@"; }

gate_scenario() {
  (($# == 2)) || {
    usage >&2
    return 2
  }
  local name=$1 fixture=$2 work base line code=0 args=()
  work="$(mktemp -d)"
  base="$(uv run python -m gates.proof.scenario_repo "$fixture" "$work/repo")"
  while IFS= read -r line; do
    line=${line//\{repo\}/$work/repo}
    args+=("${line//\{base\}/$base}")
  done <"$fixture/argv"
  "gate_$name" "${args[@]}" || code=$?
  rm -rf "$work"
  return "$code"
}
gate_dashboard_format() { bun run --cwd dashboard format:check; }
gate_dashboard_build() { bun run --cwd dashboard build; }

prepare() {
  uv sync --locked --dev
  uv lock --check
  uv run pre-commit install
  bun install --cwd dashboard --frozen-lockfile
  bun install --cwd scripts/ux-probe --frozen-lockfile
}

run_static() {
  local name
  for name in "${static_checks[@]}"; do
    "gate_$name"
  done
}

make_report_dir() {
  if [[ -z "$report_dir" ]]; then
    report_dir="$(mktemp -d)"
    trap 'rm -rf "$report_dir"' EXIT
  fi
}

collect_tier() {
  local tier=$1
  shift
  uv run python -m gates.test_evidence.capture collect --tier "$tier" --out "$report_dir/$tier-listing.json" \
    --timeout-seconds "$collect_timeout_seconds" -- "$@"
}

normalise_report() {
  uv run python -m gates.test_evidence.capture normalise "$@"
}

run_t1() {
  make_report_dir
  t1_started="$(date +%s)"
  collect_tier t1 "${t1_selection[@]}"
  COVERAGE_FILE="$report_dir/.coverage" uv run pytest "${junit_options[@]}" \
    --junitxml="$report_dir/t1-pytest.xml" --cov=agent_introspection --cov-report= "${t1_selection[@]}"
  normalise_report pytest --tier t1 "$report_dir/t1-pytest.xml" "$report_dir/t1-pytest.json"
  bun run --cwd dashboard test --reporter=junit --reporter-outfile="$report_dir/t1-bun.xml"
  normalise_report bun --tier t1 --prefix dashboard/ "$report_dir/t1-bun.xml" "$report_dir/t1-bun.json"
  gate_test_run --listing "$report_dir/t1-listing.json" "$report_dir/t1-pytest.json" "$report_dir/t1-bun.json"
  gate_test_evasion --report "$report_dir/t1-pytest.xml" --report "$report_dir/t1-bun.xml"
}

run_t2() {
  make_report_dir
  collect_tier t2 "${t2_selection[@]}"
  uv run pytest "${junit_options[@]}" --junitxml="$report_dir/t2-pytest.xml" "${t2_selection[@]}"
  normalise_report pytest --tier t2 "$report_dir/t2-pytest.xml" "$report_dir/t2-pytest.json"
  gate_test_run --listing "$report_dir/t2-listing.json" "$report_dir/t2-pytest.json"
  gate_test_evasion --report "$report_dir/t2-pytest.xml"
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
  trap 'docker rm -f "$clickhouse_container" >/dev/null 2>&1; rm -rf "$report_dir"' EXIT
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

run_lever() { gate_lever_isolation --repo .; }

run_install() {
  make_report_dir
  start_test_clickhouse
  collect_tier deferred "${deferred_selection[@]}"
  uv run pytest "${junit_options[@]}" --junitxml="$report_dir/deferred-pytest.xml" "${deferred_selection[@]}"
  normalise_report pytest --tier deferred "$report_dir/deferred-pytest.xml" "$report_dir/deferred-pytest.json"
  scan tracked "${bun_deferred_globs[@]}"
  local files=("${scanned[@]/#/./}")
  bun test --reporter=junit --reporter-outfile="$report_dir/deferred-bun.xml" "${files[@]}"
  normalise_report bun --tier deferred "$report_dir/deferred-bun.xml" "$report_dir/deferred-bun.json"
  gate_test_run --listing "$report_dir/deferred-listing.json" "$report_dir/deferred-pytest.json" "$report_dir/deferred-bun.json"
  gate_test_evasion --report "$report_dir/deferred-pytest.xml" --report "$report_dir/deferred-bun.xml"
}

gate_proofs() { uv run python -m gates.proof.validate_rule_coverage --root "${1:-.}"; }

run_proofs() {
  gate_proofs
}

(($#)) || {
  usage >&2
  exit 2
}
mode="$1"
shift
case "$mode" in
  static | t1 | t2 | lever | proofs)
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
    diff_event=--staged
    prepare
    for mode in "${hook_modes[@]}"; do
      "run_$mode"
      if [[ "$mode" == t1 ]]; then
        gate_test_budget --since "$t1_started" "$report_dir/t1-pytest.json" "$report_dir/t1-bun.json"
      fi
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
