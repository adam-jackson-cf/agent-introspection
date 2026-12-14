import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  installGatewaySelf,
  parseGatewayInstallArgs,
  uninstallGatewaySelf,
} from "./install";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const GATEWAY_DIST = join(
  REPO_ROOT,
  "src",
  "agent_introspection",
  "host",
  "runtime",
  "gateway.mjs",
);

describe("gateway.mjs self-installer", () => {
  it("installs gateway.mjs, mode-0600 auth token file, and service unit without Python", () => {
    const home = mkdtempSync(join(tmpdir(), "gateway-install-test-"));
    try {
      const report = installGatewaySelf({
        home,
        env: {
          HOME: home,
          INTROSPECTION_GATEWAY_AUTH_TOKENS: "tok-a,tok-b",
        },
        platform: "linux",
        sourceScriptPath: GATEWAY_DIST,
        runtime: "/usr/bin/node",
        listen: "127.0.0.1:4320",
        upstream: "http://127.0.0.1:4318",
        installService: true,
        activate: false,
      });

      const gwPath = join(
        home,
        ".local",
        "lib",
        "agent-introspection",
        "gateway.mjs",
      );
      expect(existsSync(gwPath)).toBe(true);
      expect(statSync(gwPath).mode & 0o777).toBe(0o755);

      const tokPath = join(
        home,
        ".config",
        "agent-introspection",
        "gateway-auth-tokens",
      );
      expect(existsSync(tokPath)).toBe(true);
      expect(statSync(tokPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(tokPath, "utf8")).toBe("tok-a\ntok-b\n");

      const unitPath = join(
        home,
        ".config",
        "systemd",
        "user",
        "agent-introspection-gateway.service",
      );
      expect(existsSync(unitPath)).toBe(true);
      expect(readFileSync(unitPath, "utf8")).toContain("--auth-token-file");
      expect((report["service"] as { state: string }).state).toBe("installed");

      const un = uninstallGatewaySelf({
        home,
        platform: "linux",
        activate: false,
      });
      expect((un["service"] as { action: string }).action).toBe("remove");
      expect(existsSync(unitPath)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("runs gateway.mjs version and install --dry-run directly under node and bun", () => {
    const parsedArgs = parseGatewayInstallArgs([
      "--listen",
      "127.0.0.1:4321",
      "--service",
      "--no-activate",
      "--dry-run",
    ]);
    expect(parsedArgs.listen).toBe("127.0.0.1:4321");
    expect(parsedArgs.installService).toBe(true);

    for (const runtime of ["node", "bun"]) {
      const ver = spawnSync(runtime, [GATEWAY_DIST, "version"], {
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(ver.status).toBe(0);
      expect(ver.stdout.trim()).toStartWith("agent-introspection-gateway ");
    }

    const home = mkdtempSync(join(tmpdir(), "gateway-cli-test-"));
    try {
      const proc = spawnSync(
        "node",
        [GATEWAY_DIST, "install", "--service", "--no-activate", "--dry-run"],
        {
          env: { HOME: home, PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      expect(proc.status).toBe(0);
      const json = JSON.parse(proc.stdout) as Record<string, unknown>;
      expect(json["dry_run"]).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
