import { describe, expect, it } from "bun:test";
import * as fc from "fast-check";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, resolveAllowedHosts, securityHeaders } from "../server";
import { loadAssets } from "./assets";
import {
  allowRemoteClickHouse,
  assertLocalAddress,
  credentialsFromEnv,
} from "./clickhouse";
import { buildWebRequest } from "./node-entry";
import { parseTomlTables } from "./toml";

const RUNS = 60;

const readMissingBinaryCfg = () =>
  '[signoz]\nclickhouse_password_command = ["/nonexistent/binary/cmd"]\n';
const failCommand = () => {
  throw new Error("ENOENT");
};

const tomlStringAtomArb = fc.string({
  unit: fc.constantFrom(
    ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789, #[]-_/.'\"\\:=",
  ),
  minLength: 0,
  maxLength: 24,
});

const untrustedHostArb = fc
  .string({
    unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-"),
    minLength: 1,
    maxLength: 16,
  })
  .map((sub) => `${sub}.untrusted.example`);

const malformedRequestTargetArb = fc.oneof(
  untrustedHostArb.map((h) => `//${h}/leak`),
  fc.constant("http://evil.example/proxy"),
  fc.constant("\\\\evil.example\\path"),
);

const malformedHostArb = fc.oneof(
  fc.constant("[invalid"),
  fc.constant("bad host with spaces"),
  fc.constant("127.0.0.1:notaport"),
  fc.constant("host\r\nX-Injected: 1"),
);

function assertTomlRoundTrip(
  items: readonly string[],
  port: number,
  allowRemote: boolean,
): void {
  const encoded = `[${items.map((s) => JSON.stringify(s)).join(", ")}]`;
  const doc = parseTomlTables(
    `# header comment\n[signoz]\nallow_remote_clickhouse = ${allowRemote}\nclickhouse_password_command = ${encoded}\n\n[dashboard]\nport = ${port}\n`,
  );
  expect(doc["signoz"]?.["allow_remote_clickhouse"]).toBe(allowRemote);
  expect(doc["signoz"]?.["clickhouse_password_command"]).toEqual([...items]);
  expect(doc["dashboard"]?.["port"]).toBe(port);
}

function assertLocalClickHousePolicy(host: string): void {
  expect(() => assertLocalAddress(`http://${host}:8123`, false)).toThrow(
    /not local/,
  );
  expect(() => assertLocalAddress(`https://${host}:8443`, true)).not.toThrow();
}

describe("Node dashboard runtime & enterprise ClickHouse helpers", () => {
  it("round-trips arbitrary quoted TOML string arrays (including commas, comments, quotes, and escapes)", () => {
    fc.assert(
      fc.property(
        fc.array(tomlStringAtomArb, { minLength: 0, maxLength: 8 }),
        fc.integer({ min: 1024, max: 65_535 }),
        fc.boolean(),
        assertTomlRoundTrip,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
  });

  it("enforces local-only ClickHouse addresses unless remote opt-in is explicit", () => {
    fc.assert(fc.property(untrustedHostArb, assertLocalClickHousePolicy), {
      seed: 20261225,
      numRuns: 30,
    });
    expect(
      allowRemoteClickHouse({ INTROSPECTION_ALLOW_REMOTE_CLICKHOUSE: "1" }),
    ).toBe(true);
  });

  it("reads ClickHouse password files and wraps failing password commands cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "ch-pw-test-"));
    try {
      const pwFile = join(dir, "pw");
      writeFileSync(pwFile, "super-secret-pw\n", { mode: 0o600 });
      expect(
        credentialsFromEnv(
          { INTROSPECTION_CLICKHOUSE_PASSWORD_FILE: pwFile },
          () => undefined,
        ),
      ).toEqual({ user: "default", password: "super-secret-pw" });
      expect(
        credentialsFromEnv(
          {
            INTROSPECTION_CLICKHOUSE_USER: "analytics",
            INTROSPECTION_CLICKHOUSE_PASSWORD_FILE: pwFile,
          },
          () => undefined,
        ),
      ).toEqual({ user: "analytics", password: "super-secret-pw" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(() =>
      credentialsFromEnv(
        { AGENT_INTROSPECTION_CONFIG: "/tmp/nonexistent-cfg.toml" },
        readMissingBinaryCfg,
        { runCommand: failCommand },
      ),
    ).toThrow(/signoz\.clickhouse_password_command could not run/);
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

  it("never throws in buildWebRequest: missing Host yields 403 and malformed Host/URL yields 400", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 32 }), (path) => {
        expect(
          buildWebRequest({ headers: {}, url: path, method: "GET" }),
        ).toEqual({ status: 403, error: "untrusted host or origin" });
      }),
      { seed: 20261225, numRuns: 30 },
    );
    fc.assert(
      fc.property(malformedRequestTargetArb, (url) => {
        expect(
          buildWebRequest({
            headers: { host: "127.0.0.1:4173" },
            url,
            method: "GET",
          }),
        ).toEqual({ status: 400, error: "bad request" });
      }),
      { seed: 20261225, numRuns: 30 },
    );
    fc.assert(
      fc.property(malformedHostArb, (host) => {
        expect(
          buildWebRequest({ headers: { host }, url: "/", method: "GET" }),
        ).toEqual({ status: 400, error: "bad request" });
      }),
      { seed: 20261225, numRuns: 20 },
    );
    expect(
      buildWebRequest({
        headers: { host: "127.0.0.1:4173" },
        url: "/api/health",
        method: "GET",
      }),
    ).toBeInstanceOf(Request);
  });

  it("enforces host allowlists across loopback, 0.0.0.0 container binds, and arbitrary untrusted hosts", async () => {
    expect(resolveAllowedHosts("127.0.0.1", undefined, {})).toEqual([
      "127.0.0.1",
    ]);
    expect(resolveAllowedHosts("0.0.0.0", undefined, {})).toContain(
      "localhost",
    );
    expect(
      resolveAllowedHosts("0.0.0.0", undefined, {
        INTROSPECTION_DASHBOARD_ALLOWED_HOSTS: "dash.internal, 10.0.0.5:8080",
      }),
    ).toEqual(
      expect.arrayContaining([
        "127.0.0.1",
        "localhost",
        "dash.internal",
        "10.0.0.5:8080",
      ]),
    );

    const app = createApp({
      query: async () => [],
      host: "0.0.0.0",
      port: () => 4199,
      allowedHosts: ["dash.internal"],
    });
    const ok = await app(
      new Request("http://dash.internal:4199/api/health", {
        headers: { host: "dash.internal:4199" },
      }),
    );
    expect(ok.status).toBe(200);

    await fc.assert(
      fc.asyncProperty(untrustedHostArb, async (evilHost) => {
        const res = await app(
          new Request(`http://${evilHost}:4199/api/health`, {
            headers: { host: `${evilHost}:4199` },
          }),
        );
        expect(res.status).toBe(403);
      }),
      { seed: 20261225, numRuns: 20 },
    );
  });
});
