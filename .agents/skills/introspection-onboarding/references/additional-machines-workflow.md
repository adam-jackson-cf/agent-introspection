# Additional machines workflow

Send harness telemetry and hook records from another machine (no local SigNoz or facts store) to the host running SigNoz and the facts store. Finish the [setup workflow](setup-workflow.md) on the host first.

## On the host

1. **Expose the target endpoint:**
   - **Telemetry Relay + Gateway (recommended for macOS & Linux):** install and run `agent-introspection gateway install --service` listening on the desired interface/port (default `127.0.0.1:4320`; override `--listen` for LAN/VPN access behind TLS/tunnel) with managed `0o600` `~/.config/agent-introspection/gateway-auth-tokens`. SigNoz `:4318` and ClickHouse `:8123` can remain on loopback.
   - **Direct-OTLP path:** SigNoz's collector port `4318` (and `4317` if gRPC harnesses export directly) must be reachable from the additional machine. If the host uses `docker-compose.clickhouse-http.yaml` (which binds `4318` to `127.0.0.1`), ask the user to remove its collector entry and recreate the stack (see [SigNoz scripts README](../scripts/signoz/README.md#the-override-and-the-filter)); keep ClickHouse `:8123` on loopback.
2. **Enable harnesses on the host:** parity is judged on the host, so `[harnesses] enabled` must include every harness any machine runs. After changing it, run `agent-introspection facts install` on the host.

## On each additional machine

1. **Install matching CLI & relay runtime:** install the matching repo commit (`uv tool install --force git+<repository-url>@<commit>`), or copy the built `relay.mjs` bundle.
2. **Configure machine role (when using CLI commands):** in `~/.config/agent-introspection/config.toml`:

   ```toml
   [machine]
   role = "additional"
   export_endpoint = "http://<collector-host>:4318"   # OTLP/HTTP base URL, never 4317 or credentials

   [harnesses]
   enabled = ["claude-code", "codex"]                 # harnesses installed on this machine
   ```

   On `role = "additional"`, ClickHouse-dependent host commands (`setup`, `facts` except `schedule status`/`remove`, `producers`, `dashboard install`, `diagnose` except `extract --offline`, and storing `probe` runs) refuse with exit 10. `[signoz]` and `[labels]` are unused here.

3. **Configure relay:** preview with `--dry-run`, confirm, then run:

   ```bash
   agent-introspection relay install \
     --mode gateway \
     --endpoint "http://<gateway-host>:4320" \
     --harness claude-code --harness agy \
     [--proxy] [--prompt-export]
   ```

   Configure `auth_token_env` (and `[relay.tls]` if using custom CA/TLS) in `~/.config/agent-introspection/relay.toml`; never put credentials inside URLs. `relay.mjs` automatically spawns a detached background flush after each hook (no separate cron/timer required).

4. **Validate:** run `agent-introspection relay doctor`, `agent-introspection relay flush --heartbeat`, and `agent-introspection doctor --live`, then confirm records arrive on the host.

## Done when

- Every additional machine's spool status is fresh in the host's Pipeline view, `relay doctor` passes with clean spool and zero rejected files, and sessions are attributed to the machine's host name.
