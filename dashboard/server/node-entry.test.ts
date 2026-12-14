import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, securityHeaders } from "../server";
import { loadAssets } from "./assets";
import {
  allowRemoteClickHouse,
  assertLocalAddress,
  credentialsFromEnv,
} from "./clickhouse";
import { parseTomlTables } from "./toml";

describe("Node dashboard runtime & enterprise ClickHouse helpers", () => {
  it("parses TOML sections without Bun.TOML", () => {
    const doc = parseTomlTables(`
      # comment
      [signoz]
      clickhouse_url = "https://ch.corp.internal:8443" # inline comment
      allow_remote_clickhouse = true
      clickhouse_password_command = ["echo", "secret"]

      [dashboard]
      port = 4188
    `);
    expect(doc["signoz"]?.["clickhouse_url"]).toBe(
      "https://ch.corp.internal:8443",
    );
    expect(doc["signoz"]?.["allow_remote_clickhouse"]).toBe(true);
    expect(doc["signoz"]?.["clickhouse_password_command"]).toEqual([
      "echo",
      "secret",
    ]);
    expect(doc["dashboard"]?.["port"]).toBe(4188);
  });

  it("blocks remote ClickHouse by default and allows it when explicitly opted in", () => {
    expect(() =>
      assertLocalAddress("http://clickhouse.internal:8123", false),
    ).toThrow(/not local/);
    expect(() =>
      assertLocalAddress("https://clickhouse.internal:8443", true),
    ).not.toThrow();
    expect(
      allowRemoteClickHouse({ INTROSPECTION_ALLOW_REMOTE_CLICKHOUSE: "1" }),
    ).toBe(true);
  });

  it("reads ClickHouse password from INTROSPECTION_CLICKHOUSE_PASSWORD_FILE", () => {
    const dir = mkdtempSync(join(tmpdir(), "ch-pw-test-"));
    try {
      const pwFile = join(dir, "pw");
      writeFileSync(pwFile, "super-secret-pw\n", { mode: 0o600 });
      const creds = credentialsFromEnv(
        { INTROSPECTION_CLICKHOUSE_PASSWORD_FILE: pwFile },
        () => undefined,
      );
      expect(creds).toEqual({ user: "default", password: "super-secret-pw" });
      const namedCreds = credentialsFromEnv(
        {
          INTROSPECTION_CLICKHOUSE_USER: "analytics",
          INTROSPECTION_CLICKHOUSE_PASSWORD_FILE: pwFile,
        },
        () => undefined,
      );
      expect(namedCreds).toEqual({
        user: "analytics",
        password: "super-secret-pw",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads static assets via node:fs without exposing server.mjs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "node-dash-assets-"));
    try {
      writeFileSync(
        join(dir, "index.html"),
        "<!doctype html><html><body>dashboard-ok</body></html>",
      );
      writeFileSync(join(dir, "server.mjs"), "console.log('internal');\n");
      const assets = await loadAssets(securityHeaders, dir);
      expect(assets.has("/index.html")).toBe(true);
      expect(assets.has("/server.mjs")).toBe(false);
      const app = createApp({ assets, port: 4173 });
      const res = await app(
        new Request("http://127.0.0.1:4173/", {
          headers: { host: "127.0.0.1:4173" },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("dashboard-ok");
      const hidden = await app(
        new Request("http://127.0.0.1:4173/server.mjs", {
          headers: { host: "127.0.0.1:4173" },
        }),
      );
      expect(hidden.status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
