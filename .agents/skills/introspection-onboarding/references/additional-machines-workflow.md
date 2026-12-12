# Additional machines workflow

Send harness telemetry and hook records from another machine (no local SigNoz or facts store) to the host running SigNoz and the facts store. Finish the [setup workflow](setup-workflow.md) on the host first.

Choose one of two transport paths:

1. **Edge + Central Ingest (recommended for macOS & Linux):** zero-dep `edge.mjs` with built-in background spool flushing, optional client-side OTLP scrubber proxy, and Bearer-token auth into the host's `ingest.mjs` service.
2. **Legacy Python spool sync (Linux systemd):** `uv tool install` + `[machine] role = "additional"` + minute `agent-introspection spool sync` timer directly to SigNoz `:4318`.

## On the host

1. **Expose the target endpoint:**
   - **Edge + Central Ingest path:** install and run `agent-introspection ingest install --service` listening on the desired interface/port (default `127.0.0.1:4320`; override `--listen` for LAN/VPN access behind TLS/tunnel) with managed `0o600` `~/.config/agent-introspection/ingest-auth-tokens`. SigNoz `:4318` and ClickHouse `:8123` can remain on loopback.
   - **Legacy direct-OTLP path:** SigNoz's collector port `4318` (and `4317` if gRPC harnesses export directly) must be reachable from the additional machine. If the host uses `docker-compose.clickhouse-http.yaml` (which binds `4318` to `127.0.0.1`), ask the user to remove its collector entry and recreate the stack (see [SigNoz scripts README](../scripts/signoz/README.md#the-override-and-the-filter)); keep ClickHouse `:8123` on loopback.
2. **Enable harnesses on the host:** parity is judged on the host, so `[harnesses] enabled` must include every harness any machine runs. After changing it, run `agent-introspection facts install` on the host.

## Option A: Edge + Central Ingest (on each additional machine)

1. **Install CLI & edge runtime:** install the matching repo commit (`uv tool install --force git+<repository-url>@<commit>`), or copy the built `edge.mjs` bundle.
2. **Configure edge:** preview with `--dry-run`, confirm, then run:

   ```bash
   agent-introspection edge install \
     --mode ingest \
     --endpoint "http://<ingest-host>:4320" \
     --harness claude-code --harness agy \
     [--proxy] [--prompt-export]
   ```

   Configure `auth_token_env` (and `[edge.tls]` if using custom CA/TLS) in `~/.config/agent-introspection/edge.toml`; never put credentials inside URLs. `edge.mjs` automatically spawns a detached background flush after each hook (no separate cron/timer required).

3. **Validate:** run `agent-introspection edge doctor` and `agent-introspection edge flush --heartbeat`, then confirm records arrive on the host.

## Option B: Legacy Python spool sync (on each additional machine)

1. **Install matching CLI revision:** `uv tool install --force git+<repository-url>@<commit>` (using `git rev-parse HEAD` from the host) so `~/.local/bin/agent-introspection` matches the host's record schemas.
2. **Configure role and endpoint** in `~/.config/agent-introspection/config.toml`:

   ```toml
   [machine]
   role = "additional"
   export_endpoint = "http://<collector-host>:4318"   # OTLP/HTTP base URL, never 4317 or credentials

   [harnesses]
   enabled = ["claude-code", "codex"]                 # harnesses installed on this machine
   ```

   On `role = "additional"`, ClickHouse-dependent host commands (`setup`, `facts` except `schedule status`/`remove`, `producers`, `dashboard install`, `diagnose` except `extract --offline`, and storing `probe` runs) refuse with exit 10. `[signoz]` and `[labels]` are unused here.

3. **Configure harnesses:** follow the [harness configuration workflow](harness-configuration-workflow.md); `harness configure` targets `[machine] export_endpoint`.
4. **Install spool sync timer (Linux systemd):** fetch the matching commit into a temp directory (`UNITS_SRC="$(mktemp -d)/repo"`), back up any existing units, and install:

   ```sh
   mkdir -p ~/.config/systemd/user
   cp "$UNITS_SRC/.agents/skills/introspection-onboarding/scripts/agent-introspection-spool-sync.service" \
      "$UNITS_SRC/.agents/skills/introspection-onboarding/scripts/agent-introspection-spool-sync.timer" \
      ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now agent-introspection-spool-sync.timer
   loginctl enable-linger "$USER"
   ```

   On non-systemd platforms, agree with the user how to run `agent-introspection spool sync` every minute (or prefer Option A).

5. **Validate:**
   - Run `agent-introspection spool sync` and `agent-introspection spool status` (backlog drains to 0, no rejected files).
   - Run `agent-introspection doctor --live` (host-only checks report `info`; `host_collector`, `hooks_endpoint`, `collector_live`, and `spool_sync` verify the remote path).
   - On the host, confirm this machine's harnesses appear in `agent-introspection doctor` and complete the [validation workflow](validation-workflow.md) live check.

## Done when

- Every additional machine's spool status is fresh in the host's Pipeline view (or `edge doctor` passes with clean spool), backlog drains with no rejected files, and sessions are attributed to the machine's host name.
