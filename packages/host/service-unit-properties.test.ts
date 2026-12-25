import { describe, expect, it } from "bun:test";
import * as fc from "fast-check";
import {
  formatHttpRequestHead,
  httpGet,
  HttpTransportError,
} from "../../telemetry/protocol/http-client";
import {
  renderSharedLaunchdPlist,
  renderSharedSystemdUnit,
} from "../core/service-unit";

const RUNS = 60;
const TARGET_URL = new URL("https://example.com/v1/logs");

const crlfOrNulCharArb = fc.constantFrom("\r", "\n", "\0");
const headerTokenArb = fc.string({
  unit: fc.constantFrom(
    ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-",
  ),
  minLength: 1,
  maxLength: 20,
});
const envVarKeyArb = fc
  .tuple(
    fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ_"),
    fc.string({
      unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_"),
      minLength: 0,
      maxLength: 16,
    }),
  )
  .map(([head, tail]) => `${head}${tail}`);
const invalidEnvKeyArb = fc.oneof(
  fc.constant(""),
  fc.constant("0BAD"),
  fc.constant("BAD-KEY"),
  fc.constant("BAD KEY"),
  fc.constant("BAD\nKEY"),
);
const safeHeaderValArb = fc.string({
  unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789 _-./:=;,"),
  minLength: 0,
  maxLength: 32,
});
const xmlAdversarialArb = fc.string({
  unit: fc.constantFrom(..."abc123 <>&\"'/\\=\n\t"),
  minLength: 1,
  maxLength: 32,
});
const systemdSafeValArb = fc.string({
  unit: fc.constantFrom(..."abc123 \\\"'%$:/-_= "),
  minLength: 0,
  maxLength: 32,
});
const nonHttpSchemeArb = fc.constantFrom(
  "file",
  "ftp",
  "gopher",
  "ws",
  "wss",
  "data",
  "javascript",
);

function assertRejectsHeaderInjection(
  name: string,
  prefix: string,
  bad: string,
  suffix: string,
): void {
  expect(() =>
    formatHttpRequestHead(TARGET_URL, "POST", {
      [name]: `${prefix}${bad}${suffix}`,
    }),
  ).toThrow(HttpTransportError);
}

function assertCleanHeadFormat(name: string, value: string): void {
  const head = formatHttpRequestHead(TARGET_URL, "POST", { [name]: value });
  expect(head.endsWith("\r\n\r\n")).toBe(true);
  const lines = head.slice(0, -4).split("\r\n");
  expect(lines.length).toBeGreaterThanOrEqual(2);
}

function assertEscapedPlist(
  label: string,
  arg: string,
  logPath: string,
  envKey: string,
  envVal: string,
): void {
  const plist = renderSharedLaunchdPlist({
    label,
    programArgs: ["/usr/bin/node", arg],
    logDir: logPath,
    env: { [envKey]: envVal },
  });
  for (const m of plist.matchAll(
    /<(?:string|key)>([^<]*)<\/(?:string|key)>/g,
  )) {
    const body = m[1]!;
    expect(body).not.toMatch(/[<>]/);
    expect(body).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
  }
  expect(plist.match(/<string>/g)?.length).toBe(
    plist.match(/<\/string>/g)?.length,
  );
}

function assertRejectsSystemdNewline(
  key: string,
  a: string,
  bad: string,
  b: string,
): void {
  expect(() =>
    renderSharedSystemdUnit({
      description: "desc",
      execStart: ["/bin/true"],
      env: { [key]: `${a}${bad}${b}` },
    }),
  ).toThrow(/must not contain newlines/);
}

function assertRejectsInvalidEnvKey(key: string): void {
  expect(() =>
    renderSharedSystemdUnit({
      description: "desc",
      execStart: ["/bin/true"],
      env: { [key]: "ok" },
    }),
  ).toThrow(/invalid systemd environment variable name/);
}

function assertEscapedSystemdUnit(
  desc: string,
  key: string,
  val: string,
): void {
  const unit = renderSharedSystemdUnit({
    description: desc,
    execStart: ["/usr/bin/node", "gateway.mjs"],
    env: { [key]: val },
  });
  const lines = unit.split("\n");
  const descLine = lines.find((l) => l.startsWith("Description="));
  const envPrefix = `Environment="${key}=`;
  const envLine = lines.find((l) => l.startsWith(envPrefix));
  expect(descLine).toBeDefined();
  expect(envLine).toBeDefined();
  const envPayload = envLine!.slice(envPrefix.length, -1);
  expect(envPayload.replaceAll("%%", "")).not.toContain("%");
}

describe("protocol & service-unit security fast-check properties", () => {
  it("rejects any CR/LF/NUL header injection in formatHttpRequestHead and any non-http(s) scheme in httpGet", async () => {
    fc.assert(
      fc.property(
        headerTokenArb,
        safeHeaderValArb,
        crlfOrNulCharArb,
        safeHeaderValArb,
        assertRejectsHeaderInjection,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
    fc.assert(
      fc.property(headerTokenArb, safeHeaderValArb, assertCleanHeadFormat),
      { seed: 20261225, numRuns: RUNS },
    );
    await fc.assert(
      fc.asyncProperty(nonHttpSchemeArb, async (scheme) => {
        await expect(
          httpGet(`${scheme}://example.com/resource`, { timeoutMs: 500 }),
        ).rejects.toThrow(/unsupported protocol/);
      }),
      { seed: 20261225, numRuns: 14 },
    );
  });

  it("escapes arbitrary XML characters in launchd plists and enforces env-key/newline/quoting invariants in systemd units", () => {
    fc.assert(
      fc.property(
        xmlAdversarialArb,
        xmlAdversarialArb,
        xmlAdversarialArb,
        envVarKeyArb,
        xmlAdversarialArb,
        assertEscapedPlist,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
    fc.assert(fc.property(invalidEnvKeyArb, assertRejectsInvalidEnvKey), {
      seed: 20261225,
      numRuns: 10,
    });
    fc.assert(
      fc.property(
        envVarKeyArb,
        systemdSafeValArb,
        crlfOrNulCharArb,
        systemdSafeValArb,
        assertRejectsSystemdNewline,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
    fc.assert(
      fc.property(
        xmlAdversarialArb,
        envVarKeyArb,
        systemdSafeValArb,
        assertEscapedSystemdUnit,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
  });
});
