import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { IDENTITY_STRIPPED_KEYS } from "./credential-keys";
import {
  detectArgumentExposures,
  detectTextExposures,
  SIGNATURE_CHARS,
} from "./metadata";
import {
  decodeExportLogsRequest,
  decodeExportTracesRequest,
  encodeExportLogsRequest,
  encodeExportTracesRequest,
  type ProtoAnyValue,
  type ProtoKeyValue,
} from "./otlp-proto";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
  type OtlpScrubOptions,
} from "./otlp-scrub";
import {
  EXPOSURE_SNIPPET_MAX_CHARS,
  redactCoreSecrets,
  redactHomePaths,
  shannonEntropy,
} from "./redact";

const RUNS = 100;
const OPTS: OtlpScrubOptions = {
  hostId: "prop-host",
  promptExport: false,
  directEnrich: true,
};

interface SecretCase {
  embed: string;
  rawNeedle: string;
  expectDetect: boolean;
}

const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const AWS_BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const tokenArb = (minLength: number, maxLength: number) =>
  fc
    .string({ unit: fc.constantFrom(...ALNUM), minLength, maxLength })
    .filter((s) => !/(?:example|dummy|fake|xxxx|redacted|changeme)/i.test(s));

const HIGH_ENTROPY_SEED = "k9Mp2qR7vN4bL8zW";
const KV_SECRET_ALPHABET = "BCDFGHJKLMNPQRSTVWXYZbcdfghjklmnpqrstvwxyz23456789";

const kvSecretTok = (minLength: number, maxLength: number) =>
  fc
    .string({
      unit: fc.constantFrom(...KV_SECRET_ALPHABET),
      minLength: Math.max(4, minLength - HIGH_ENTROPY_SEED.length),
      maxLength: Math.max(6, maxLength - HIGH_ENTROPY_SEED.length),
    })
    .map((rest) => `${HIGH_ENTROPY_SEED}${rest}`.slice(0, maxLength))
    .filter((s) => s.length >= minLength && shannonEntropy(s) >= 3.7);

const highEntropyTok = (exactLength: number) =>
  fc
    .string({
      unit: fc.constantFrom(...ALNUM),
      minLength: Math.max(4, exactLength - HIGH_ENTROPY_SEED.length),
      maxLength: Math.max(4, exactLength - HIGH_ENTROPY_SEED.length),
    })
    .map((rest) => `${HIGH_ENTROPY_SEED}${rest}`.slice(0, exactLength))
    .filter(
      (s) =>
        !/(?:example|dummy|fake|xxxx|redacted|changeme)/i.test(s) &&
        shannonEntropy(s) >= 3.7,
    );

const mixedTok = (minLength: number, maxLength: number) =>
  fc
    .string({
      unit: fc.constantFrom(...ALNUM),
      minLength: Math.max(4, minLength - HIGH_ENTROPY_SEED.length),
      maxLength: Math.max(6, maxLength - HIGH_ENTROPY_SEED.length),
    })
    .map((rest) => `${HIGH_ENTROPY_SEED}${rest}`.slice(0, maxLength))
    .filter(
      (s) =>
        s.length >= minLength &&
        !/(?:example|dummy|fake|xxxx|redacted|changeme)/i.test(s) &&
        shannonEntropy(s) >= 3.7,
    );

const noiseArb = fc.string({
  unit: fc.constantFrom(
    ..."abcdefghijklmnopqrstuvwxyz0123456789 _-.,:;/{}[]()\\'\"\n",
  ),
  minLength: 0,
  maxLength: 28,
});

const safeKeyArb = fc
  .string({
    unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"),
    minLength: 3,
    maxLength: 10,
  })
  .map((s) => `custom.safe_${s}`);

const prefixedCaseArb: fc.Arbitrary<SecretCase> = fc.oneof(
  highEntropyTok(93).map((t) => ({
    embed: `sk-ant-api03-${t}AA`,
    rawNeedle: t.slice(0, 24),
    expectDetect: true,
  })),
  fc.tuple(highEntropyTok(20), highEntropyTok(20)).map(([a, b]) => ({
    embed: `sk-${a}T3BlbkFJ${b}`,
    rawNeedle: a,
    expectDetect: true,
  })),
  highEntropyTok(36).map((t) => ({
    embed: `ghp_${t}`,
    rawNeedle: t,
    expectDetect: true,
  })),
  fc.tuple(highEntropyTok(22), highEntropyTok(59)).map(([a, b]) => ({
    embed: `github_pat_${a}_${b}`,
    rawNeedle: a,
    expectDetect: true,
  })),
  mixedTok(16, 24).map((t) => ({
    embed: `Bearer ${t}`,
    rawNeedle: t,
    expectDetect: true,
  })),
);

const secretCaseArb: fc.Arbitrary<SecretCase> = fc.oneof(
  prefixedCaseArb,
  fc
    .string({
      unit: fc.constantFrom(...AWS_BASE32),
      minLength: 10,
      maxLength: 10,
    })
    .map((rest) => `W3M5N7${rest}`)
    .filter(
      (s) =>
        !/(?:EXAMPLE|DUMMY|FAKE|XXXX)/i.test(s) && shannonEntropy(s) >= 3.1,
    )
    .map((t) => ({
      embed: `AKIA${t}`,
      rawNeedle: `AKIA${t}`,
      expectDetect: true,
    })),
  fc
    .tuple(mixedTok(16, 20), mixedTok(16, 20), mixedTok(16, 20))
    .map(([h, p, s]) => ({
      embed: `eyJ${h}.eyJ${p}.${s}`,
      rawNeedle: s,
      expectDetect: true,
    })),
  fc
    .tuple(tokenArb(4, 8), mixedTok(16, 20), tokenArb(4, 8))
    .map(([u, p, h]) => ({
      embed: `https://${u}:${p}@${h}.internal/api`,
      rawNeedle: p,
      expectDetect: true,
    })),
  highEntropyTok(56).map((b) => ({
    embed: `-----BEGIN RSA PRIVATE KEY-----\n${b}\n-----END RSA PRIVATE KEY-----`,
    rawNeedle: b,
    expectDetect: true,
  })),
  fc
    .tuple(
      fc.constantFrom("password", "api_key", "access_token"),
      kvSecretTok(16, 22),
    )
    .map(([k, v]) => ({
      embed: `${k}=${v}`,
      rawNeedle: v,
      expectDetect: true,
    })),
  kvSecretTok(16, 22).map((v) => ({
    embed: `token=${v}`,
    rawNeedle: v,
    expectDetect: true,
  })),
);

const strAttr = (key: string, s: string): ProtoKeyValue => ({
  key,
  value: { stringValue: s },
});

function buildTraceBatch(
  name: string,
  statusMsg: string,
  attrs: ProtoKeyValue[],
  eventAttrs: ProtoKeyValue[] = [],
) {
  const resAttrs = [strAttr("service.name", "claude-code")];
  const span = {
    name,
    status: { message: statusMsg, unknown: [] },
    attributes: attrs,
    events: [{ name: "evt", attributes: eventAttrs, unknown: [] }],
    unknown: [],
  };
  const json = Buffer.from(
    JSON.stringify({
      resourceSpans: [
        { resource: { attributes: resAttrs }, scopeSpans: [{ spans: [span] }] },
      ],
    }),
  );
  const proto = encodeExportTracesRequest({
    resourceSpans: [
      {
        resource: { attributes: resAttrs, unknown: [] },
        scopeSpans: [{ spans: [span], unknown: [] }],
        unknown: [],
      },
    ],
    unknown: [],
  });
  return { json, proto };
}

function buildLogBatch(
  attrs: ProtoKeyValue[],
  body?: ProtoAnyValue,
  eventName = "codex.tool_result",
) {
  const resAttrs = [strAttr("service.name", "codex-cli")];
  const fullAttrs = [strAttr("event.name", eventName), ...attrs];
  const rec = { eventName, attributes: fullAttrs, ...(body ? { body } : {}) };
  const json = Buffer.from(
    JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: resAttrs },
          scopeLogs: [{ logRecords: [rec] }],
        },
      ],
    }),
  );
  const proto = encodeExportLogsRequest({
    resourceLogs: [
      {
        resource: { attributes: resAttrs, unknown: [] },
        scopeLogs: [{ logRecords: [{ ...rec, unknown: [] }], unknown: [] }],
        unknown: [],
      },
    ],
    unknown: [],
  });
  return { json, proto };
}

const anyValStr = (v?: ProtoAnyValue): string => {
  if (!v) return "";
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return v.intValue;
  if (v.doubleValue !== undefined) return String(v.doubleValue);
  return v.boolValue !== undefined ? String(v.boolValue) : "";
};

function attrsToMap(attrs: ProtoKeyValue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of attrs) out[kv.key] = anyValStr(kv.value);
  return out;
}

type JsonSpan = { attributes: ProtoKeyValue[]; status: { message: string } };
type JsonLog = { attributes: ProtoKeyValue[]; body: ProtoAnyValue };

const firstJsonSpan = (buf: Buffer): JsonSpan =>
  (
    JSON.parse(buf.toString("utf8")) as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: JsonSpan[] }> }>;
    }
  ).resourceSpans[0]!.scopeSpans[0]!.spans[0]!;

const firstJsonLog = (buf: Buffer): JsonLog =>
  (
    JSON.parse(buf.toString("utf8")) as {
      resourceLogs: Array<{ scopeLogs: Array<{ logRecords: JsonLog[] }> }>;
    }
  ).resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;

function assertSecretScrubbed(
  sc: SecretCase,
  prefix: string,
  suffix: string,
  attrKey: string,
): void {
  const text = `${prefix} ${sc.embed} ${suffix}`;
  expect(redactCoreSecrets(text, true)).not.toContain(sc.rawNeedle);
  const textExp = detectTextExposures(text, "tool_output");
  const argExp = detectArgumentExposures(
    { cmd: text },
    JSON.stringify({ cmd: text }),
  );
  if (sc.expectDetect) {
    expect(textExp?.kinds.length).toBeGreaterThanOrEqual(1);
    expect(textExp?.snippet).not.toContain(sc.rawNeedle);
    expect(argExp?.kinds.length).toBeGreaterThanOrEqual(1);
    expect(argExp?.snippet).not.toContain(sc.rawNeedle);
  }
  const trace = buildTraceBatch(
    `tool ${sc.embed}`,
    `failed: ${text}`,
    [strAttr(attrKey, text)],
    [strAttr("event.detail", text)],
  );
  const tj = scrubOtlpTracesJson(trace.json, OPTS);
  const tp = scrubOtlpTracesProtobuf(trace.proto, OPTS);
  const log = buildLogBatch(
    [
      strAttr("arguments", JSON.stringify({ cmd: text })),
      strAttr("output", `Error: ${text}`),
      strAttr("success", "false"),
      strAttr(attrKey, text),
    ],
    { stringValue: text },
  );
  const lj = scrubOtlpLogsJson(log.json, OPTS);
  const lp = scrubOtlpLogsProtobuf(log.proto, OPTS);
  for (const res of [tj, tp, lj, lp]) {
    expect(res.body.toString("utf8")).not.toContain(sc.rawNeedle);
    if (sc.expectDetect)
      expect(res.stats.exposuresTagged).toBeGreaterThanOrEqual(1);
  }
}

describe("telemetry/protocol scrubber fast-check properties", () => {
  test("a. zero raw-secret survival across first- and second-order egress", () => {
    fc.assert(
      fc.property(
        secretCaseArb,
        noiseArb,
        noiseArb,
        safeKeyArb,
        assertSecretScrubbed,
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("b. zero home-path survival in spans, logs, and exposure snippets", () => {
    const userArb = tokenArb(6, 12).map((s) => `usr${s}`);
    const subPathArb = tokenArb(3, 10).map((s) => `proj/${s}.ts`);
    fc.assert(
      fc.property(
        fc.constantFrom("/Users/", "/home/", "/root/"),
        userArb,
        subPathArb,
        highEntropyTok(36),
        (rootPrefix, user, subPath, tok) => {
          const homePath =
            rootPrefix === "/root/"
              ? `/root/${subPath}`
              : `${rootPrefix}${user}/${subPath}`;
          const forbidden = rootPrefix === "/root/" ? "/root/" : user;
          const combined = `err at ${homePath} ghp_${tok}`;
          expect(redactHomePaths(homePath)).not.toContain(forbidden);
          const trace = buildTraceBatch(
            `run ${homePath}`,
            `Error: ${combined}`,
            [strAttr("custom.path", combined)],
          );
          const log = buildLogBatch(
            [strAttr("output", combined)],
            { stringValue: combined },
            "custom.event",
          );
          for (const out of [
            scrubOtlpTracesJson(trace.json, OPTS).body,
            scrubOtlpTracesProtobuf(trace.proto, OPTS).body,
            scrubOtlpLogsJson(log.json, OPTS).body,
          ]) {
            expect(out.toString("utf8")).not.toContain(forbidden);
          }
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("c. JSON <-> Protobuf scrubbing parity for spans and logs", () => {
    const attrPairArb = fc.oneof(
      fc.tuple(safeKeyArb, tokenArb(2, 16)).map(([k, v]) => strAttr(k, v)),
      fc
        .tuple(safeKeyArb, fc.boolean())
        .map(([k, boolValue]): ProtoKeyValue => ({
          key: k,
          value: { boolValue },
        })),
      fc
        .tuple(safeKeyArb, fc.integer({ min: 0, max: 9999 }))
        .map(([k, n]): ProtoKeyValue => ({
          key: k,
          value: { intValue: String(n) },
        })),
      fc
        .tuple(
          fc.constantFrom("api_key", "password", "prompt"),
          tokenArb(8, 14),
        )
        .map(([k, v]) => strAttr(k, v)),
    );
    fc.assert(
      fc.property(
        fc.array(attrPairArb, { minLength: 1, maxLength: 6 }),
        secretCaseArb,
        (extraAttrs, sc) => {
          const dedup = new Map<string, ProtoKeyValue>();
          for (const kv of extraAttrs) dedup.set(kv.key, kv);
          dedup.set("custom.payload", strAttr("custom.payload", sc.embed));
          const attrs = [...dedup.values()];
          const trace = buildTraceBatch("span-op", `fail ${sc.embed}`, attrs);
          const tj = scrubOtlpTracesJson(trace.json, OPTS);
          const tp = scrubOtlpTracesProtobuf(trace.proto, OPTS);
          const jSpan = firstJsonSpan(tj.body);
          const pSpan = decodeExportTracesRequest(tp.body).resourceSpans[0]!
            .scopeSpans[0]!.spans[0]!;
          expect(attrsToMap(pSpan.attributes)).toEqual(
            attrsToMap(jSpan.attributes),
          );
          expect(pSpan.status?.message).toBe(jSpan.status.message);
          expect(tp.stats.exposuresTagged).toBe(tj.stats.exposuresTagged);
          const log = buildLogBatch(
            attrs,
            { stringValue: `log ${sc.embed}` },
            "custom.log",
          );
          const lj = scrubOtlpLogsJson(log.json, OPTS);
          const lp = scrubOtlpLogsProtobuf(log.proto, OPTS);
          const jLog = firstJsonLog(lj.body);
          const pLog = decodeExportLogsRequest(lp.body).resourceLogs[0]!
            .scopeLogs[0]!.logRecords[0]!;
          expect(attrsToMap(pLog.attributes)).toEqual(
            attrsToMap(jLog.attributes),
          );
          expect(pLog.body?.stringValue).toBe(jLog.body.stringValue);
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("d. idempotence of JSON scrubbing with zero additional stripped fields", () => {
    fc.assert(
      fc.property(secretCaseArb, safeKeyArb, noiseArb, (sc, key, noise) => {
        const trace = buildTraceBatch(
          `op ${sc.embed}`,
          `error ${noise} ${sc.embed}`,
          [
            strAttr(key, `${noise} ${sc.embed}`),
            strAttr("api_key", sc.embed),
            strAttr("prompt", `hello ${sc.embed}`),
          ],
        );
        const t1 = scrubOtlpTracesJson(trace.json, OPTS);
        const t2 = scrubOtlpTracesJson(t1.body, OPTS);
        expect(t2.body.toString("utf8")).toBe(t1.body.toString("utf8"));
        expect(t2.stats.fieldsStripped).toBe(0);
        const log = buildLogBatch(
          [strAttr(key, `${noise} ${sc.embed}`), strAttr("secret", sc.embed)],
          { stringValue: `${noise} ${sc.embed}` },
          "custom.event",
        );
        const l1 = scrubOtlpLogsJson(log.json, OPTS);
        const l2 = scrubOtlpLogsJson(l1.body, OPTS);
        expect(l2.body.toString("utf8")).toBe(l1.body.toString("utf8"));
        expect(l2.stats.fieldsStripped).toBe(0);
      }),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("e. forbidden key stripping, opt-in promptExport, and length caps", () => {
    const fKeyArb = fc.constantFrom(
      "prompt",
      "arguments",
      "output",
      "authorization",
      "api_key",
      "secret",
      "password",
      "email",
      "exception.stacktrace",
      "gen_ai.tool.call.arguments",
      "gen_ai.tool.call.result",
    );
    const longMsgArb = fc.string({
      unit: fc.constantFrom(..."abcdef012345 "),
      minLength: 1050,
      maxLength: 1400,
    });
    fc.assert(
      fc.property(
        fKeyArb,
        longMsgArb,
        highEntropyTok(36),
        (fKey, longMsg, tok) => {
          const trace = buildTraceBatch("op", `Error: ${longMsg} ghp_${tok}`, [
            strAttr(fKey, `val ghp_${tok}`),
            strAttr("error.message", `err ${longMsg}`),
          ]);
          const span = firstJsonSpan(
            scrubOtlpTracesJson(trace.json, OPTS).body,
          );
          const map = attrsToMap(span.attributes);
          expect(map[fKey]).toBeUndefined();
          expect(span.status.message.length).toBeLessThanOrEqual(
            SIGNATURE_CHARS,
          );
          expect((map["error.message"] ?? "").length).toBeLessThanOrEqual(120);
          expect((map["x.exposure_snippet"] ?? "").length).toBeLessThanOrEqual(
            EXPOSURE_SNIPPET_MAX_CHARS,
          );
          const optIn = scrubOtlpTracesJson(trace.json, {
            ...OPTS,
            promptExport: true,
          });
          expect(optIn.body.toString("utf8")).not.toContain(tok);
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("f. stripped identity attrs never trigger exposure tags or survive", () => {
    const idValArb = fc.oneof(
      fc
        .tuple(tokenArb(4, 10), tokenArb(4, 10))
        .map(([u, d]) => `${u}@${d}.example.org`),
      tokenArb(12, 24),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...IDENTITY_STRIPPED_KEYS),
        idValArb,
        (key, val) => {
          const trace = buildTraceBatch("claude_code.tool", "ok", [
            strAttr(key, val),
            strAttr("gen_ai.tool.name", "Read"),
          ]);
          const tj = scrubOtlpTracesJson(trace.json, OPTS);
          const tp = scrubOtlpTracesProtobuf(trace.proto, OPTS);
          expect(tj.stats.exposuresTagged).toBe(0);
          expect(tp.stats.exposuresTagged).toBe(0);
          expect(tj.body.toString("utf8")).not.toContain(val);
          expect(tp.body.toString("utf8")).not.toContain(val);
          expect(tj.body.toString("utf8")).not.toContain("x.exposure_kinds");
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });
});
