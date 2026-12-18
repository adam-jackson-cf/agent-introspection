#!/usr/bin/env bash
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
CLICKHOUSE_IMAGE=${SANDBOX_CLICKHOUSE_IMAGE:-clickhouse/clickhouse-server:25.8}
SYSTEM_PATH=/usr/bin:/bin:/usr/sbin:/sbin
while IFS= read -r git_variable; do
  unset "$git_variable"
done < <(compgen -e | grep '^GIT_' || true)

die() {
  printf 'sandbox: %s\n' "$*" >&2
  exit 1
}

need_root() {
  [ -n "${1-}" ] && [ -f "$1/state/sandbox" ] || die "not a sandbox root: ${1-<none>}"
  cd "$1" && pwd -P
}

free_port() {
  node -e 'const net = require("node:net"); const s = net.createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });'
}

write_fake() {
  cat >"$ROOT/fakebin/$1" <<EOF
#!/bin/sh
printf '%s %s\n' "$1" "\$*" >>"$ROOT/state/calls.log"
$2
EOF
  chmod 755 "$ROOT/fakebin/$1"
}

make_fakes() {
  mkdir -p "$ROOT/fakebin"
  cat >"$ROOT/fakebin/launchd.mjs" <<'LAUNCHD'
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const jobs = join(process.env.SANDBOX_ROOT, "state/launchd");
mkdirSync(jobs, { recursive: true });
const args = process.argv.slice(2);

function unescapeXml(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function parsePlist(xml) {
  const tokens = xml.match(/<\/?(?:dict|array|key|string|integer|true|false)\s*\/?>|[^<]+/g) || [];
  let idx = tokens.findIndex((t) => /^<dict\s*\/?>$/.test(t));
  function readValue() {
    while (idx < tokens.length && /^\s*$/.test(tokens[idx])) idx += 1;
    const tok = tokens[idx++];
    if (!tok || tok === "<dict/>") return {};
    if (tok === "<array/>") return [];
    if (tok === "<true/>") return true;
    if (tok === "<false/>") return false;
    if (tok === "<string>" || tok === "<integer>") {
      const close = tok === "<string>" ? "</string>" : "</integer>";
      let body = "";
      while (idx < tokens.length && tokens[idx] !== close) body += tokens[idx++];
      idx += 1;
      const text = unescapeXml(body);
      return tok === "<integer>" ? Number.parseInt(text, 10) : text;
    }
    if (tok === "<array>") {
      const arr = [];
      while (idx < tokens.length) {
        while (idx < tokens.length && /^\s*$/.test(tokens[idx])) idx += 1;
        if (tokens[idx] === "</array>") {
          idx += 1;
          break;
        }
        arr.push(readValue());
      }
      return arr;
    }
    if (tok === "<dict>") {
      const obj = {};
      while (idx < tokens.length) {
        while (idx < tokens.length && /^\s*$/.test(tokens[idx])) idx += 1;
        if (tokens[idx] === "</dict>") {
          idx += 1;
          break;
        }
        if (tokens[idx] === "<key>") {
          idx += 1;
          let key = "";
          while (idx < tokens.length && tokens[idx] !== "</key>") key += tokens[idx++];
          idx += 1;
          obj[unescapeXml(key)] = readValue();
        } else {
          idx += 1;
        }
      }
      return obj;
    }
    return null;
  }
  return idx >= 0 ? readValue() : {};
}

function stop(label) {
  const marker = join(jobs, label);
  if (!existsSync(marker)) return;
  const pid = Number.parseInt(readFileSync(marker, "utf8").trim() || "0", 10);
  if (pid > 0) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Process group already stopped.
    }
  }
  rmSync(marker, { force: true });
}

if (args[0] === "list" || args[0] === "print") {
  const label = (args[args.length - 1] || "").split("/").pop();
  process.exit(existsSync(join(jobs, label)) ? 0 : 113);
}
if (args[0] === "bootout") {
  stop((args[1] || "").split("/").pop());
}
if (args[0] === "bootstrap") {
  const job = parsePlist(readFileSync(args[2], "utf8"));
  stop(job.Label);
  let pid = 0;
  if (job.KeepAlive) {
    const logFd = openSync(job.StandardOutPath || "/dev/null", "a");
    const env = { HOME: process.env.HOME, ...(job.EnvironmentVariables || {}) };
    const [cmd, ...cmdArgs] = job.ProgramArguments || [];
    const child = spawn(cmd, cmdArgs, {
      cwd: job.WorkingDirectory,
      env,
      stdio: ["ignore", logFd, logFd],
      detached: true,
    });
    child.unref();
    closeSync(logFd);
    pid = child.pid || 0;
  }
  writeFileSync(join(jobs, job.Label), String(pid), "utf8");
}
process.exit(0);
LAUNCHD
  cat >"$ROOT/fakebin/systemd.mjs" <<'SYSTEMD'
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.HOME;
const units = join(home, ".config/systemd/user");
const state = join(process.env.SANDBOX_ROOT, "state/systemd");
mkdirSync(state, { recursive: true });
const args = process.argv.slice(2).filter((arg) => arg !== "--user");
const verb = args[0] || "";
const names = args.slice(1).filter((arg) => !arg.startsWith("--"));
const now = args.includes("--now");

function unquote(value) {
  let out = value;
  if (out.length >= 2 && out[0] === '"' && out[out.length - 1] === '"') {
    out = out.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  }
  return out.replaceAll("%%", "%");
}

function shlexSplit(text) {
  const out = [];
  let cur = "";
  let quote = "";
  let inToken = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        cur += text[++i];
      } else if (ch === quote) {
        quote = "";
      } else {
        cur += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      cur += text[++i];
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        out.push(cur);
        cur = "";
        inToken = false;
      }
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (inToken) out.push(cur);
  return out;
}

function unit(name) {
  const keys = {};
  for (const line of readFileSync(join(units, name), "utf8").split(/\r?\n/)) {
    if (line.includes("=") && !line.startsWith("[") && !line.startsWith("#")) {
      const idx = line.indexOf("=");
      const key = line.slice(0, idx);
      const value = line.slice(idx + 1);
      (keys[key] ||= []).push(value);
    }
  }
  return keys;
}

function stop(name) {
  const marker = join(state, `${name}.active`);
  if (!existsSync(marker)) return;
  const pid = Number.parseInt(readFileSync(marker, "utf8").trim() || "0", 10);
  if (pid > 0) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Process group already stopped.
    }
  }
  rmSync(marker, { force: true });
}

function start(name) {
  stop(name);
  let pid = 0;
  if (name.endsWith(".service")) {
    const keys = unit(name);
    const env = { HOME: home };
    for (const item of keys.Environment || []) {
      const decoded = unquote(item);
      const idx = decoded.indexOf("=");
      if (idx >= 0) env[decoded.slice(0, idx)] = decoded.slice(idx + 1);
    }
    const command = shlexSplit(keys.ExecStart[0]).map((word) =>
      word.replaceAll("$$", "$").replaceAll("%%", "%"),
    );
    const logFd = openSync(join(state, `${name}.log`), "a");
    const [cmd, ...cmdArgs] = command;
    const child = spawn(cmd, cmdArgs, {
      cwd: keys.WorkingDirectory[0].replaceAll("%%", "%"),
      env,
      stdio: ["ignore", logFd, logFd],
      detached: true,
    });
    child.unref();
    closeSync(logFd);
    pid = child.pid || 0;
  }
  writeFileSync(join(state, `${name}.active`), String(pid), "utf8");
}

for (const name of names) {
  if (verb === "start" || verb === "restart" || (verb === "enable" && now)) {
    start(name);
  }
  if (verb === "stop" || (verb === "disable" && now)) {
    stop(name);
  }
  if (verb === "enable") {
    writeFileSync(join(state, `${name}.enabled`), "", "utf8");
  }
  if (verb === "disable") {
    rmSync(join(state, `${name}.enabled`), { force: true });
  }
  if (verb === "is-active") {
    const active = existsSync(join(state, `${name}.active`));
    console.log(active ? "active" : "inactive");
    process.exit(active ? 0 : 3);
  }
  if (verb === "is-enabled") {
    const enabled = existsSync(join(state, `${name}.enabled`));
    console.log(enabled ? "enabled" : "disabled");
    process.exit(enabled ? 0 : 1);
  }
}
process.exit(0);
SYSTEMD
  write_fake launchctl "exec node \"$ROOT/fakebin/launchd.mjs\" \"\$@\""
  write_fake systemctl "exec node \"$ROOT/fakebin/systemd.mjs\" \"\$@\""
  write_fake docker 'echo "docker is disabled in the sandbox" >&2; exit 1'
  write_fake claude "case \"\$1\" in --version) echo \"2.1.285 (Claude Code)\"; exit 0 ;; esac
echo \"claude is a stand-in in the sandbox\" >&2; exit 1"
  write_fake codex "case \"\$1\" in --version) echo \"codex-cli 0.156.1\"; exit 0 ;; esac
echo \"codex is a stand-in in the sandbox\" >&2; exit 1"
  write_fake omp "link=\"\$HOME/.omp/plugins/node_modules/agent-introspection-activity\"
case \"\$1 \$2\" in
  \"plugin link\") mkdir -p \"\${link%/*}\" && ln -sfn \"\$3\" \"\$link\" ;;
  \"plugin uninstall\") rm -f \"\$link\" ;;
  --version*) echo \"18.4.4\" ;;
esac
exit 0"
}

link_tools() {
  mkdir -p "$ROOT/tools"
  for name in bun node git curl; do
    found=$(command -v "$name" 2>/dev/null) || continue
    ln -sf "$found" "$ROOT/tools/$name"
  done
  [ -e "$ROOT/tools/bun" ] && [ -e "$ROOT/tools/node" ] || die "bun and node must be installed"
}

write_runner() {
  local bun_cache caches=""
  bun_cache=$(cd "$REPO/dashboard" && bun pm cache 2>/dev/null | tail -1 || true)
  if [ -n "$bun_cache" ]; then caches="BUN_INSTALL_CACHE_DIR=\"$bun_cache\" "; fi
  cat >"$ROOT/state/bashenv" <<'BASHENV'
source() {
  case "${1-}" in */shell-snapshots/*) return 0 ;; esac
  builtin source "$@"
}
BASHENV
  cat >"$ROOT/run" <<EOF
#!/bin/sh
# Runs a shell command line inside the sandbox, in the current directory: an empty
# home, the sandbox PATH, and no variable of the calling environment. It is also the
# CLAUDE_CODE_SHELL_PREFIX of \`sandbox.sh agent\`, which passes each command line as
# one argument. Usage: run 'COMMAND LINE'.
[ "\$#" -gt 0 ] || { echo "usage: run 'COMMAND LINE'" >&2; exit 2; }
exec env -i \\
  HOME="$ROOT/home" USER="\${USER-}" LOGNAME="\${LOGNAME-}" TERM="\${TERM-dumb}" \\
  LANG=en_US.UTF-8 TMPDIR="$ROOT/tmp" SHELL=/bin/bash BASH_ENV="$ROOT/state/bashenv" \\
  PATH="$ROOT/home/.local/bin:$ROOT/fakebin:$ROOT/tools:$SYSTEM_PATH" \\
  ${caches}SANDBOX_ROOT="$ROOT" \\
  /bin/bash -c "\$*"
EOF
  chmod 755 "$ROOT/run"
}

tunnel() {
  nohup ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "$2" "$DOCKER_SSH" >"$ROOT/state/$1-tunnel.log" 2>&1 &
  echo $! >"$ROOT/state/$1-tunnel.pid"
}

remote_docker() {
  local socket="/tmp/ai-fi-$STAMP.sock"
  tunnel docker "$socket:/var/run/docker.sock"
  echo "unix://$socket" >"$ROOT/state/docker_host"
  export DOCKER_HOST="unix://$socket"
  for _ in $(seq 20); do
    docker info >/dev/null 2>&1 && return 0
    sleep 1
  done
  die "Docker on $DOCKER_SSH did not answer through the forwarded socket; see $ROOT/state/docker-tunnel.log"
}

start_clickhouse() {
  local name="ai-sandbox-${STAMP}" address port
  if [ -n "$DOCKER_SSH" ]; then remote_docker; fi
  docker info >/dev/null 2>&1 || die "Docker is not running (start Docker Desktop or OrbStack), or pass --no-clickhouse"
  docker run -d --name "$name" -p 127.0.0.1::8123 -e CLICKHOUSE_SKIP_USER_SETUP=1 \
    --label dev.agent-introspection.sandbox="$ROOT" "$CLICKHOUSE_IMAGE" >/dev/null
  echo "$name" >"$ROOT/state/container"
  address=$(docker port "$name" 8123/tcp | head -1)
  port=${address##*:}
  if [ -n "$DOCKER_SSH" ]; then
    local remote=$port
    port=$(
      set -e
      free_port
    )
    tunnel clickhouse "127.0.0.1:$port:127.0.0.1:$remote"
  fi
  CLICKHOUSE_URL="http://127.0.0.1:$port"
  for _ in $(seq 60); do
    curl -fsS "$CLICKHOUSE_URL/ping" >/dev/null 2>&1 && break
    sleep 1
  done
  curl -fsS "$CLICKHOUSE_URL/ping" >/dev/null || die "ClickHouse did not start; see: docker logs $name"
  docker exec -i "$name" clickhouse-client --multiquery <"$HERE/signoz-stub.sql"
  echo "$CLICKHOUSE_URL" >"$ROOT/state/clickhouse_url"
  OTLP_PORT=$(
    set -e
    free_port
  )
  nohup bun "$HERE/otlp_stub.ts" "$OTLP_PORT" "$CLICKHOUSE_URL" "$ROOT/state" \
    >"$ROOT/state/collector.log" 2>&1 &
  echo $! >"$ROOT/state/collector.pid"
  echo "http://127.0.0.1:$OTLP_PORT" >"$ROOT/state/otlp_endpoint"
}

cmd_create() {
  local clickhouse=true
  DOCKER_SSH=""
  STAMP=$(date +%Y%m%d-%H%M%S)
  ROOT="$REPO/.tmp/sandbox/$STAMP"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --root)
        ROOT=$2
        shift 2
        ;;
      --no-clickhouse)
        clickhouse=false
        shift
        ;;
      --docker-ssh)
        DOCKER_SSH=$2
        shift 2
        ;;
      *) die "unknown option $1" ;;
    esac
  done
  [ ! -e "$ROOT" ] || die "$ROOT exists"
  local changes head
  changes="$(git -C "$REPO" status --porcelain)"
  if [ -n "$changes" ]; then
    printf 'sandbox: note: uncommitted changes are not in the sandbox (it clones HEAD)\n' >&2
  fi
  mkdir -p "$ROOT/state" "$ROOT/home" "$ROOT/tmp"
  ROOT=$(cd "$ROOT" && pwd)
  echo "$STAMP" >"$ROOT/state/sandbox"
  (cd "$ROOT" && pwd -P) >"$ROOT/state/root"
  : >"$ROOT/state/calls.log"
  git clone --quiet --no-local "$REPO" "$ROOT/repo"
  head="$(git -C "$REPO" rev-parse HEAD)"
  git -C "$ROOT/repo" checkout --quiet --detach "$head"
  mkdir -p "$ROOT/home/.claude" "$ROOT/home/.codex"
  make_fakes
  link_tools
  write_runner
  if $clickhouse; then start_clickhouse; fi
  ln -sfn "$ROOT" "$REPO/.tmp/sandbox/latest" 2>/dev/null || true
  echo "$ROOT"
}

cmd_run() {
  ROOT=$(
    set -e
    need_root "${1-}"
  )
  shift
  cd "$ROOT/repo" && "$ROOT/run" "$@"
}

STEP=0
FAILED=0
step() {
  local name=$1 expect=$2 code=0
  shift 2
  STEP=$((STEP + 1))
  local log
  log="$ROOT/state/verify/$(printf '%02d' "$STEP")-$name.log"
  (cd "$ROOT/repo" && "$ROOT/run" "$@") >"$log" 2>"${log%.log}.err" || code=$?
  if [ "$expect" = any ] || [ "$code" = "$expect" ]; then
    printf '  ok    %-28s exit %s\n' "$name" "$code"
  else
    printf '  FAIL  %-28s exit %s (expected %s): %s\n' "$name" "$code" "$expect" "${log%.log}.{log,err}"
    FAILED=$((FAILED + 1))
  fi
}

check() {
  local name=$1 out=""
  shift
  if out="$("$@" 2>&1)"; then
    printf '  ok    %s\n' "$name"
  else
    printf '  FAIL  %s\n' "$name"
    if [ -n "$out" ]; then
      printf '%s\n' "$out" | sed 's/^/        /'
    fi
    FAILED=$((FAILED + 1))
  fi
}

json_check() {
  node -e '
    const fs = require("node:fs");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const fn = new Function("d", "return Boolean(" + process.argv[2] + ");");
    process.exit(fn(d) ? 0 : 1);
  ' "$1" "$2"
}

fresh_hook_recorded() {
  local count
  count="$(
    set -e
    clickhouse_count "introspection.hook_events WHERE session_id = 'fresh-1'"
  )"
  test "$count" -ge 1
}

clickhouse_count() {
  local url
  url="$(cat "$ROOT/state/clickhouse_url")"
  curl -fsS "$url/" --data-binary "SELECT count() FROM $1"
}

dashboard_port() {
  cat "$ROOT/state/dashboard_port"
}

wait_for_dashboard() {
  local port
  port="$(
    set -e
    dashboard_port
  )"
  for _ in $(seq 30); do
    curl -fsS -m 2 "http://127.0.0.1:$port/" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

dashboard_views_clean() {
  local view window since now port status=0
  port="$(
    set -e
    dashboard_port
  )"
  since="$(date -u -v-7d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '7 days ago' +%Y-%m-%dT%H:%M:%SZ)"
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  window="start=$since&end=$now"
  for view in overview verification instruction tools models context friction cost safety pipeline; do
    if ! curl -fsS -m 30 "http://127.0.0.1:$port/api/view?view=$view&$window" >"$ROOT/state/verify/view-$view.json"; then
      echo "view $view request failed" >&2
      status=1
      continue
    fi
    if ! node -e '
      const fs = require("node:fs");
      const errors = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).errors;
      if (errors && (Array.isArray(errors) ? errors.length > 0 : Object.keys(errors).length > 0)) {
        console.error("view " + process.argv[1] + " has errors: " + JSON.stringify(errors));
        process.exit(1);
      }
    ' "$view" "$ROOT/state/verify/view-$view.json"; then
      status=1
    fi
  done
  return "$status"
}

cmd_verify() {
  ROOT=$(
    set -e
    need_root "${1-}"
  )
  [ -f "$ROOT/state/clickhouse_url" ] || die "verify needs the sandbox ClickHouse (created without --no-clickhouse)"
  local ch otlp home=$ROOT/home logs=$ROOT/state/verify
  ch=$(cat "$ROOT/state/clickhouse_url")
  otlp=$(cat "$ROOT/state/otlp_endpoint")
  rm -rf "$logs" && mkdir -p "$logs"
  local port
  port="$(
    set -e
    free_port
  )"
  echo "$port" >"$ROOT/state/dashboard_port"
  local options="--clickhouse-url $ch --otlp-endpoint $otlp --backfill-days 1 --dashboard-port $port"
  echo "verify: $ROOT"
  # shellcheck disable=SC2016
  step install-cli 0 'bun packages/cli/build.ts && mkdir -p "$HOME/.local/bin" && ln -sf "$PWD/dist/agent-introspection.mjs" "$HOME/.local/bin/agent-introspection"'
  step cli-help 0 'agent-introspection --help'
  step signoz-detect any 'agent-introspection signoz detect'
  step setup-dry-run 0 "agent-introspection setup --dry-run $options"
  check "dry run wrote no config" test ! -e "$home/.config/agent-introspection/config.toml"
  check "dry run installed no hooks" test ! -e "$home/.claude/settings.json"
  step setup 0 "agent-introspection setup $options"
  local setup_log
  setup_log=$logs/$(printf '%02d' "$STEP")-setup.log
  check "setup: every step ran" json_check "$setup_log" 'd.stopped_at == null'
  check "config written" test -f "$home/.config/agent-introspection/config.toml"
  check "claude-code hooks registered" grep -q relay.mjs "$home/.claude/settings.json"
  check "codex export configured" grep -q otel "$home/.codex/config.toml"
  check "relay installed executable" test -x "$home/.local/lib/agent-introspection/relay.mjs"
  local system
  system="$(uname -s)"
  if [ "$system" = Darwin ]; then
    check "sync job bootstrapped (fake launchd)" grep -q "launchctl bootstrap .*dev.agent-introspection.sync" "$ROOT/state/calls.log"
    check "dashboard service bootstrapped (fake launchd)" grep -q "launchctl bootstrap .*dev.agent-introspection.dashboard" "$ROOT/state/calls.log"
  else
    check "sync timer enabled (fake systemd)" test -f "$ROOT/state/systemd/agent-introspection-sync.timer.enabled"
    check "dashboard service started (fake systemd)" test -f "$ROOT/state/systemd/agent-introspection-dashboard.service.active"
  fi
  check "dashboard built in the clone" test -f "$ROOT/repo/dashboard/dist/index.html"
  check "facts store created in ClickHouse" clickhouse_count introspection.hook_events
  step facts-verify 0 'agent-introspection facts verify'
  check "dashboard config names port $port" grep -q "^port = $port$" "$home/.config/agent-introspection/config.toml"
  check "dashboard service answers on $port" wait_for_dashboard
  check "every dashboard view queries cleanly" dashboard_views_clean
  step hook-event 0 "printf '%s' '{\"session_id\":\"fresh-1\",\"hook_event_name\":\"PreToolUse\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"git status\"},\"tool_use_id\":\"fresh-tool-1\",\"cwd\":\"/srv/work\"}' | node \"\$HOME/.local/lib/agent-introspection/relay.mjs\" hook claude-code PreToolUse --no-flush && node \"\$HOME/.local/lib/agent-introspection/relay.mjs\" flush"
  step facts-sync 0 'agent-introspection facts sync'
  check "hook record reached the facts store" fresh_hook_recorded
  step doctor any 'agent-introspection doctor'
  local doctor_log
  doctor_log=$logs/$(printf '%02d' "$STEP")-doctor.log
  check "doctor: no failing check" json_check "$doctor_log" '(d.summary?.fail ?? 0) === 0'
  step setup-rerun 0 "agent-introspection setup $options"
  step remove-hooks 0 'agent-introspection harness remove-hooks claude-code'
  check "hooks removed, export kept" sh -c "! grep -q relay.mjs '$home/.claude/settings.json' && grep -q OTEL '$home/.claude/settings.json'"
  step dashboard-remove 0 'agent-introspection dashboard remove'
  step schedule-remove 0 'agent-introspection facts schedule remove'
  echo
  if [ "$FAILED" -eq 0 ]; then
    echo "verify: passed ($STEP steps); logs in $logs"
  else
    echo "verify: $FAILED failed; logs in $logs"
    if [ -f "$doctor_log" ]; then
      node -e '
        const fs = require("node:fs");
        const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        for (const c of doc.checks || []) {
          if (c.status === "fail" || c.status === "warn") {
            console.log("  doctor " + c.status + ": " + c.name + " (" + (c.harness || "") + "): " + (c.detail || ""));
          }
        }
      ' "$doctor_log" || true
    fi
    return 1
  fi
}

cmd_agent() {
  ROOT=$(
    set -e
    need_root "${1-}"
  )
  shift
  local model=sonnet budget=5 allow_local=false
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --model)
        model=$2
        shift 2
        ;;
      --budget)
        budget=$2
        shift 2
        ;;
      --allow-local-signoz)
        allow_local=true
        shift
        ;;
      *) die "unknown option $1" ;;
    esac
  done
  command -v claude >/dev/null || die "claude is not installed"
  if ! $allow_local && { curl -fsS -m 2 http://127.0.0.1:8123/ping >/dev/null 2>&1 \
    || curl -sS -m 2 -o /dev/null http://127.0.0.1:4318/ 2>/dev/null; }; then
    die "a SigNoz answers on 127.0.0.1:8123 or :4318; stop it, or pass --allow-local-signoz"
  fi
  [ -f "$ROOT/state/clickhouse_url" ] || die "agent needs the sandbox ClickHouse"
  local prompt=$ROOT/state/agent-prompt.txt transcript=$ROOT/state/agent-transcript.jsonl
  local clickhouse_url otlp_endpoint prompt_text
  clickhouse_url="$(cat "$ROOT/state/clickhouse_url")"
  otlp_endpoint="$(cat "$ROOT/state/otlp_endpoint")"
  sed -e "s|{{CLICKHOUSE_URL}}|$clickhouse_url|g" \
    -e "s|{{OTLP_ENDPOINT}}|$otlp_endpoint|g" \
    "$HERE/agent-prompt.txt" >"$prompt"
  prompt_text="$(cat "$prompt")"
  echo "agent: a fresh Claude Code session installs from $ROOT/repo; transcript: $transcript"
  local unset=() name
  for name in $(env | grep -oE '^(OTEL_[A-Za-z0-9_]*|CLAUDECODE|CLAUDE_CODE_(SESSION_ID|CHILD_SESSION|ENTRYPOINT|ENHANCED_TELEMETRY_BETA|MESSAGING_[A-Za-z0-9_]*))=' | tr -d =); do
    unset+=(-u "$name")
  done
  (
    cd "$ROOT/repo"
    env ${unset[@]+"${unset[@]}"} CLAUDE_CODE_ENABLE_TELEMETRY=0 \
      CLAUDE_CODE_SHELL_PREFIX="$ROOT/run" claude -p "$prompt_text" \
      --model "$model" --max-budget-usd "$budget" \
      --permission-mode bypassPermissions \
      --setting-sources project,local --strict-mcp-config --no-session-persistence \
      --disallowedTools Edit Write NotebookEdit WebFetch WebSearch Agent \
      --output-format stream-json --verbose >"$transcript"
  ) || echo "agent: the session exited non-zero" >&2
  node -e '
    const fs = require("node:fs");
    let result = null;
    for (const line of fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      // The first result is the report; later ones answer background-task notices.
      if (event.type === "result" && result === null) {
        result = event;
      }
    }
    console.log(result ? (result.result || "") : "no result event; see the transcript");
  ' "$transcript" | tee "$ROOT/state/agent-report.md"
}

signal_sandbox_process() {
  local pid="$1" pattern="$2" cmdline
  shift 2
  cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [ "${pid:-0}" -gt 0 ] && grep -qF -- "$pattern" <<<"$cmdline"; then
    kill "$@" 2>/dev/null || true
  fi
}

cmd_destroy() {
  ROOT=$(
    set -e
    need_root "${1-}"
  )
  local recorded
  recorded="$(cat "$ROOT/state/root" 2>/dev/null)" || recorded=""
  [ "$recorded" = "$ROOT" ] || die "refusing to delete $ROOT: not created as this sandbox"
  for job in "$ROOT"/state/launchd/* "$ROOT"/state/systemd/*.active; do
    [ -f "$job" ] || continue
    pid=$(cat "$job")
    signal_sandbox_process "$pid" "$ROOT" -TERM -- "-$pid"
  done
  if [ -f "$ROOT/state/collector.pid" ]; then
    pid=$(cat "$ROOT/state/collector.pid")
    signal_sandbox_process "$pid" otlp_stub.ts "$pid"
  fi
  if [ -f "$ROOT/state/docker_host" ]; then
    export DOCKER_HOST
    DOCKER_HOST=$(cat "$ROOT/state/docker_host")
  fi
  if [ -f "$ROOT/state/container" ]; then
    docker rm -f "$(cat "$ROOT/state/container")" >/dev/null 2>&1 || true
  fi
  for tunnel_pid in "$ROOT"/state/*-tunnel.pid; do
    [ -f "$tunnel_pid" ] || continue
    pid=$(cat "$tunnel_pid")
    signal_sandbox_process "$pid" "ssh -N" "$pid"
  done
  if [ -f "$ROOT/state/docker_host" ]; then
    local socket
    socket="$(sed 's|^unix://||' "$ROOT/state/docker_host")"
    rm -f "$socket"
  fi
  rm -rf "$ROOT"
  echo "destroyed $ROOT"
}

LEVER_DOCTOR_MARKER="LEVER DOCTOR FAILED"
DOCTOR_WAIT_SECONDS=20

bounded() {
  local seconds=$1 pid waited=0
  shift
  BOUNDED_STATUS=1
  set -m
  "$@" >/dev/null 2>&1 &
  pid=$!
  set +m
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$seconds" ]; then
      kill -KILL -- "-$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  BOUNDED_STATUS=0
  wait "$pid" || BOUNDED_STATUS=$?
}

lever_doctor() {
  local tool
  for tool in bun node git curl docker; do
    command -v "$tool" >/dev/null 2>&1 || {
      echo "$tool is not installed"
      return 0
    }
  done
  if [ -z "$DOCKER_SSH" ]; then
    bounded "$DOCTOR_WAIT_SECONDS" docker info
    if [ "$BOUNDED_STATUS" -ne 0 ]; then
      echo "Docker did not answer within $DOCTOR_WAIT_SECONDS s"
      return 0
    fi
  fi
}

lever_ports() {
  local file
  [ -f "$1/state/dashboard_port" ] && cat "$1/state/dashboard_port"
  for file in "$1/state/clickhouse_url" "$1/state/otlp_endpoint"; do
    [ -f "$file" ] && sed 's|.*:||; s|/.*||' "$file"
  done
  return 0
}

lever_finish() {
  local code=$?
  trap - EXIT
  if [ -n "${ROOT-}" ] && [ -f "$ROOT/state/sandbox" ]; then
    mkdir -p "$LEVER_EVIDENCE/state"
    cp -R "$ROOT/state/." "$LEVER_EVIDENCE/state/"
    lever_ports "$ROOT" >"$LEVER_EVIDENCE/ports"
    bash "$HERE/control.sh" destroy "$ROOT" >>"$LEVER_EVIDENCE/destroy.log" 2>&1 || code=1
  fi
  echo "lever: exit $code; evidence in $LEVER_EVIDENCE" >&2
  exit "$code"
}

cmd_lever() {
  local data="" reason code=0 create=()
  LEVER_EVIDENCE=""
  DOCKER_SSH=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --data-dir)
        data=$2
        shift 2
        ;;
      --evidence-dir)
        LEVER_EVIDENCE=$2
        shift 2
        ;;
      --docker-ssh)
        DOCKER_SSH=$2
        create=(--docker-ssh "$2")
        shift 2
        ;;
      *) die "unknown option $1" ;;
    esac
  done
  [ -n "$data" ] && [ -n "$LEVER_EVIDENCE" ] \
    || die "usage: control.sh lever --data-dir DIR --evidence-dir DIR [--docker-ssh USER@HOST]"
  mkdir -p "$LEVER_EVIDENCE"
  LEVER_EVIDENCE=$(cd "$LEVER_EVIDENCE" && pwd)
  reason=$(
    set -e
    lever_doctor
  )
  if [ -n "$reason" ]; then
    printf '%s: %s\n' "$LEVER_DOCTOR_MARKER" "$reason" | tee "$LEVER_EVIDENCE/doctor.txt" >&2
    exit 3
  fi
  trap lever_finish EXIT
  cmd_create --root "$data" ${create[@]+"${create[@]}"} >"$LEVER_EVIDENCE/create.log" 2>&1
  bash "$HERE/control.sh" verify "$ROOT" >"$LEVER_EVIDENCE/verify.log" 2>&1 || code=$?
  cd "$REPO"
  return "$code"
}

command=${1-}
[ -n "$command" ] || die "usage: control.sh create|run|verify|agent|destroy|lever ..."
shift
case "$command" in
  create) cmd_create "$@" ;;
  run) cmd_run "$@" ;;
  verify) cmd_verify "$@" ;;
  agent) cmd_agent "$@" ;;
  destroy) cmd_destroy "$@" ;;
  lever) cmd_lever "$@" ;;
  *) die "unknown command $command" ;;
esac
