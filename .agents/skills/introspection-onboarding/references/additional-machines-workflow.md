# Additional machines workflow

Forward harness telemetry and hooks from another machine (no local SigNoz or facts store) to the host running SigNoz and the facts store. Finish the [setup workflow](setup-workflow.md) on the host first.

## On the host

1. **Expose the target endpoint:**
   - **Telemetry Relay + Gateway (recommended):** install and run `agent-introspection gateway install --service` with authentication configured (`INTROSPECTION_GATEWAY_AUTH_TOKENS` or `--auth-token-file`, creating/using `0o600` `~/.config/agent-introspection/gateway-auth-tokens`; never expose an unauthenticated gateway on LAN/VPN). Default bind is `127.0.0.1:4320` — expose behind TLS/tunnel or override `--listen`. SigNoz `:4318` and ClickHouse `:8123` stay on loopback.
   - **Direct-OTLP path:** make SigNoz collector port `4318` (and `4317` for gRPC harnesses) reachable from the client machine (if using `docker-compose.clickhouse-http.yaml`, remove its collector entry and recreate — see [SigNoz scripts README](../scripts/signoz/README.md)); keep ClickHouse `:8123` on loopback.
2. **Enable harnesses on the host:** parity is evaluated on the host, so `[harnesses] enabled` must include every harness any machine runs. After changing it, run `agent-introspection facts install` on the host.

## On each additional machine

1. **Install runtime:** install the matching repo commit (`uv tool install --force git+<repository-url>@<commit>`), or copy the built `relay.mjs` bundle (Node.js ≥18 only).
2. **Configure machine role (when using CLI commands):** in `~/.config/agent-introspection/config.toml`:

   ```toml
   [machine]
   role = "additional"
   export_endpoint = "http://<collector-host>:4318"   # direct-OTLP base URL (never 4317 or credentials)

   [harnesses]
   enabled = ["claude-code", "codex"]                 # harnesses on this machine
   ```

   On `role = "additional"`, ClickHouse-dependent host commands (`facts` except `schedule status`/`remove`, `producers`, `dashboard install`, `diagnose` except `extract --offline`, `probe` storage/`history`) refuse with exit `10` (`setup` stops at `config` and exits `30`). `[signoz]` and `[labels]` are unused.

3. **Configure relay:** preview with `--dry-run`, confirm, then run (pass `--proxy` in gateway mode so native OTLP also routes through the gateway while `:4318` stays loopback-only on the host):

   ```bash
   agent-introspection relay install \
     --mode gateway \
     --endpoint "https://<gateway-host>" \
     --harness claude-code --harness codex \
     --proxy [--prompt-export]
   ```

   `relay install` has no CLI flags for auth/TLS — configure `auth_token_env` or `auth_token_command` (or env `AGENT_INTROSPECTION_RELAY_AUTH_TOKEN`) and `[relay.tls]` (`ca_file`, `cert_file`, `key_file`) in `~/.config/agent-introspection/relay.toml` (preserved on reruns; never embed credentials in URLs).

4. **Validate:**
   - **Gateway path:** run `agent-introspection relay doctor` and `agent-introspection relay flush --heartbeat`, then confirm records arrive on the host (do not use `doctor --live`, which posts unauthenticated to `export_endpoint`).
   - **Direct-OTLP path:** run `agent-introspection relay doctor`, `agent-introspection relay flush --heartbeat`, and `agent-introspection doctor --live`, then confirm records arrive on the host.

## Done when

- Every additional machine's spool status is fresh in the host's Pipeline view, `relay doctor` passes with clean spool and zero rejected files, and sessions are attributed to the machine's host name.
