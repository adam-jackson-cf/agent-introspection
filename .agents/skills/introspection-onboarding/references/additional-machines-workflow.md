# Additional machines workflow

Forward harness telemetry and hooks from another machine (no local SigNoz or facts store) to the host running SigNoz and the facts store. Finish the [setup workflow](setup-workflow.md) (or [`deploy/README.md`](../../../../deploy/README.md)) on the host first.

## On the host

1. **Expose the target endpoint:**
   - **Telemetry Relay + Gateway (recommended):** run `gateway.mjs` with Bearer authentication configured — either via `deploy/compose.yaml` (Docker or Podman) or natively with Node.js ≥18:

     ```bash
     INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
       node telemetry/dist/gateway.mjs install --listen 127.0.0.1:4320 --upstream http://127.0.0.1:4318 --service
     ```

     Creates/uses `0o600` `~/.config/agent-introspection/gateway-auth-tokens`; never expose an unauthenticated gateway on LAN/VPN. Expose `127.0.0.1:4320` behind corporate TLS, reverse proxy, or Tailscale Serve while keeping SigNoz `:4318` and ClickHouse `:8123` private.

   - **Direct-OTLP path:** make SigNoz collector port `4318` (and `4317` for gRPC harnesses) reachable from the client machine (if using `docker-compose.clickhouse-http.yaml`, remove its collector entry and recreate — see [SigNoz scripts README](../scripts/signoz/README.md)); keep ClickHouse `:8123` on loopback.

2. **Enable harnesses on the host:** parity is evaluated on the host, so `[harnesses] enabled` must include every harness any machine runs. After changing it, run `agent-introspection facts install` on the host.

## On each additional machine (Node.js ≥18 only)

1. **Copy and install `relay.mjs`:** download `relay.mjs` + `relay.mjs.sha256` from GitHub Releases (or copy `telemetry/relay.mjs` from `@adam-jackson-cf/agent-introspection` / `telemetry/dist/relay.mjs` from a checkout), verify its SHA-256 checksum, preview with `--dry-run`, confirm, then run without `--dry-run` (pass `--proxy` so native OTLP routes through the loopback scrubber while `:4318` stays loopback-only on the host):

   ```bash
   AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="<token>" \
     node relay.mjs install \
       --mode gateway \
       --endpoint "https://<gateway-host>" \
       --harness claude-code --harness codex \
       --proxy --save-auth-token [--prompt-export] \
       [--ca-file /path/to/ca.pem] \
       --dry-run
   ```

   - Omit `--harness` to auto-detect installed harnesses (`claude-code`, `codex`, `oh-my-pi`, `antigravity-cli`).
   - Confirm whether the user wants `--prompt-export` on this machine: off by default, and required on each producer whose prompts should be labeled by the host's optional Jev prompt labeling (`[labels] typesafe_key_command` stays on the analytics host only; never place the TypeSafe AI API key on producer machines).
   - Auth can also be configured via `--auth-token-env <VAR>`, `--auth-token-file <path>`, or `--auth-token-command "<cmd>"`, and mTLS via `--ca-file` / `--cert-file` / `--key-file` (preserved on reruns; never embed credentials in URLs).
   - `--no-activate` skips `launchctl`/`systemctl --user` activation (useful for MDM staging or containers).

2. **Validate:**
   - Run `node ~/.local/lib/agent-introspection/relay.mjs doctor` and `node ~/.local/lib/agent-introspection/relay.mjs flush --heartbeat`, then confirm records arrive on the host.
   - _(Optional CLI path)_ If `agent-introspection` is also installed on this machine, set `[machine] role = "additional"` and `export_endpoint = "http://<collector-host>:4318"` in `~/.config/agent-introspection/config.toml`; ClickHouse-dependent host commands refuse with exit `10`.

## Done when

- Every additional machine's spool status is fresh in the host's Pipeline view, `relay.mjs doctor` passes with clean spool and zero rejected files, and sessions are attributed to the machine's host name.
