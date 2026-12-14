#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s static|t1|t2|lever|install|prepare\n       %s check <name> [path ...]\n' "$0" "$0"
  printf '       %s --prepare-only\n       %s --tier edit|commit|ci [--skip-audit]\n' "$0" "$0"
}

checks_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
run_script="$checks_dir/run.sh"
repo_root="$(cd "$checks_dir/.." && pwd)"
cd "$repo_root"
export PYTHONDONTWRITEBYTECODE=1

uv_options=()
offline=0
if [[ "${CI_GATE_OFFLINE:-0}" == 1 || "${UV_OFFLINE:-0}" == 1 ]]; then
  offline=1
  export UV_OFFLINE=1
  uv_options=(--offline --no-sync)
fi

# shellcheck source=static_gates.sh
source "$checks_dir/static_gates.sh"
# shellcheck source=tier_runners.sh
source "$checks_dir/tier_runners.sh"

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
      edit)
        verify_prepared
        run_edit
        ;;
      commit)
        verify_prepared
        run_commit
        ;;
      ci)
        verify_prepared
        uv_run python -m checks.budget 300 CI bash "$run_script" --run-ci "$@"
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
