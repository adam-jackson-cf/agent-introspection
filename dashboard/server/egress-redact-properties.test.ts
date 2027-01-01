import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { sanitizePayloadWithJson } from "../../packages/core/egress";
import {
  detectExposureKinds,
  EgressSanitizationError,
  redactErrorText,
  SAFE_EXACT_KEYS,
  sanitizeResponsePayload,
  SECRET_EXPOSURE_KINDS,
} from "./egress-redact";
import { shannonEntropy } from "../../telemetry/protocol/redact";

const RUNS = 100;
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

const tokenArb = (minLength: number, maxLength: number) =>
  fc
    .string({ unit: fc.constantFrom(...ALNUM), minLength, maxLength })
    .filter((s) => !/(?:example|dummy|fake|xxxx|redacted|changeme)/i.test(s));

const HIGH_ENTROPY_SEED = "k9Mp2qR7vN4bL8zW";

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

const mixedTokenArb = (minLength: number, maxLength: number) =>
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

interface SecretSample {
  embed: string;
  needle: string;
}

const secretArb: fc.Arbitrary<SecretSample> = fc.oneof(
  highEntropyTok(93).map((t) => ({
    embed: `sk-ant-api03-${t}AA`,
    needle: t.slice(0, 24),
  })),
  highEntropyTok(36).map((t) => ({ embed: `ghp_${t}`, needle: t })),
  fc
    .tuple(mixedTokenArb(16, 20), mixedTokenArb(16, 20), mixedTokenArb(16, 20))
    .map(([h, p, s]) => ({ embed: `eyJ${h}.eyJ${p}.${s}`, needle: s })),
  fc
    .tuple(tokenArb(4, 8), mixedTokenArb(16, 20), tokenArb(4, 8))
    .map(([u, p, h]) => ({
      embed: `https://${u}:${p}@${h}.internal/db`,
      needle: p,
    })),
  mixedTokenArb(16, 22).map((t) => ({ embed: `Bearer ${t}`, needle: t })),
  highEntropyTok(56).map((b) => ({
    embed: `-----BEGIN EC PRIVATE KEY-----\n${b}\n-----END EC PRIVATE KEY-----`,
    needle: b,
  })),
  fc
    .tuple(
      fc.constantFrom("password", "api_key", "secret"),
      mixedTokenArb(16, 22),
    )
    .map(([k, v]) => ({ embed: `${k}=${v}`, needle: v })),
);

const homeArb = fc
  .tuple(
    fc.constantFrom("/Users/", "/home/", "/root/"),
    tokenArb(6, 12).map((s) => `dev${s}`),
    tokenArb(3, 10),
  )
  .map(([prefix, user, leaf]) =>
    prefix === "/root/"
      ? { path: `/root/${leaf}/cfg.toml`, needle: "/root/" }
      : { path: `${prefix}${user}/${leaf}/cfg.toml`, needle: user },
  );

const freeKeyArb = fc.constantFrom(
  "detail",
  "failure_signature",
  "reason",
  "snippet",
  "message",
  "error",
  "status_message",
  "exemplar",
);

const hasRemainingSecret = (text: string): boolean =>
  detectExposureKinds(text).some((kind) => SECRET_EXPOSURE_KINDS.has(kind));

describe("dashboard/server/egress-redact fast-check properties", () => {
  test("arbitrary nested ClickHouse rows never leak secrets or home paths and are idempotent", () => {
    fc.assert(
      fc.property(
        secretArb,
        homeArb,
        freeKeyArb,
        fc.integer({ min: 0, max: 500 }),
        (sec, home, field, count) => {
          const payload = {
            view: "safety",
            data: {
              rows: [
                {
                  [field]: `failed at ${home.path}: ${sec.embed}`,
                  nested: {
                    snippets: [sec.embed, home.path],
                    meta: {
                      count,
                      ok: true,
                      note: `${home.path} ${sec.embed}`,
                    },
                  },
                },
              ],
            },
            errors: {
              query: `ClickHouse error near ${home.path}: ${sec.embed}`,
            },
          };
          const once = sanitizeResponsePayload(payload);
          const serialized = JSON.stringify(once);
          expect(serialized).not.toContain(sec.needle);
          expect(serialized).not.toContain(home.needle);
          expect(hasRemainingSecret(serialized)).toBe(false);

          const twice = sanitizeResponsePayload(once);
          expect(twice).toEqual(once);
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("redactErrorText strips secrets and home paths and is idempotent", () => {
    fc.assert(
      fc.property(secretArb, homeArb, (sec, home) => {
        const raw = `Error loading ${home.path}: ${sec.embed}`;
        const once = redactErrorText(raw);
        expect(once).not.toContain(sec.needle);
        expect(once).not.toContain(home.needle);
        expect(hasRemainingSecret(once)).toBe(false);
        expect(redactErrorText(once)).toBe(once);
      }),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("SAFE_EXACT_KEYS still redact high-confidence secrets without leaking", () => {
    const highConfArb = fc.oneof(
      fc.tuple(highEntropyTok(20), highEntropyTok(20)).map(([a, b]) => ({
        embed: `sk-${a}T3BlbkFJ${b}`,
        needle: a,
      })),
      fc
        .tuple(
          mixedTokenArb(16, 20),
          mixedTokenArb(16, 20),
          mixedTokenArb(16, 20),
        )
        .map(([h, p, s]) => ({ embed: `eyJ${h}.eyJ${p}.${s}`, needle: s })),
      fc
        .tuple(tokenArb(4, 8), mixedTokenArb(16, 20), tokenArb(4, 8))
        .map(([u, p, h]) => ({
          embed: `https://${u}:${p}@${h}.internal/x`,
          needle: p,
        })),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...SAFE_EXACT_KEYS),
        highConfArb,
        (safeKey, sec) => {
          const row = { [safeKey]: sec.embed };
          try {
            const sanitized = sanitizeResponsePayload(row);
            const json = JSON.stringify(sanitized);
            expect(json).not.toContain(sec.needle);
            expect(sanitizeResponsePayload(sanitized)).toEqual(sanitized);
          } catch (err) {
            expect(err).toBeInstanceOf(EgressSanitizationError);
          }
        },
      ),
      { seed: 20261216, numRuns: RUNS },
    );
  });

  test("per-walk memoization preserves exact JSON output and EgressAudit counts on repeated keys and values", () => {
    fc.assert(
      fc.property(secretArb, homeArb, freeKeyArb, (sec, home, field) => {
        const row = {
          [field]: `${home.path} ${sec.embed}`,
          email_note: `user@example.test ${home.path}`,
          clean: "claude-code",
        };
        const single = sanitizePayloadWithJson(
          { rows: [row] },
          { includeEmails: true, warn: () => undefined },
        );
        const repeated = sanitizePayloadWithJson(
          { rows: [row, { ...row }, { ...row }] },
          { includeEmails: true, warn: () => undefined },
        );
        const repRows = (repeated.value as { rows: unknown[] }).rows;
        const oneRow = (single.value as { rows: unknown[] }).rows[0];
        expect(repRows).toEqual([oneRow, oneRow, oneRow]);
        expect(repeated.audit.scrubbed_fields).toBe(
          single.audit.scrubbed_fields * 3,
        );
        expect(repeated.audit.detected_kinds).toEqual(
          single.audit.detected_kinds,
        );
        expect(repeated.json).not.toContain(sec.needle);
        expect(repeated.json).not.toContain(home.needle);
      }),
      { seed: 20261216, numRuns: RUNS },
    );
  });
});
