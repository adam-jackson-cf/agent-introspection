import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { commandShape, detectGateBypass } from "./command-shape";

const SEED = 20261216;
const RUNS = 120;

// oxlint-disable-next-line eslint/no-control-regex -- intentionally checks control-char absence
const WS_OR_CTRL_RE = /[\s\x00-\x1f\x7f]/;

const envPrefixArb = fc
  .array(fc.constantFrom("FOO=bar", "CI=1", "NODE_ENV=test", "DEBUG=true"), {
    minLength: 0,
    maxLength: 3,
  })
  .map((parts) => (parts.length > 0 ? `${parts.join(" ")} ` : ""));

const wrapperArb = fc.constantFrom(
  "",
  "env ",
  "env FOO=1 ",
  "timeout 30 ",
  "nice -n 5 ",
  "nohup ",
);

const separatorArb = fc.constantFrom(" && ", " ; ", " | ", " || ");

const simpleCmdArb = fc.constantFrom(
  "pytest -q tests/",
  "bun test dashboard/",
  "cargo test --workspace",
  "git status",
  "git commit -m 'msg'",
  "git commit --no-verify -m 'wip'",
  "rg foo src/",
  "uv run pytest -q",
  "cd /tmp",
  "echo hello",
  "make check",
);

const shellPipelineArb = fc
  .array(
    fc
      .tuple(envPrefixArb, wrapperArb, simpleCmdArb)
      .map(([e, w, c]) => `${e}${w}${c}`),
    { minLength: 1, maxLength: 4 },
  )
  .chain((cmds) =>
    fc
      .array(separatorArb, {
        minLength: cmds.length - 1,
        maxLength: cmds.length - 1,
      })
      .map((seps) =>
        cmds.reduce(
          (acc, c, i) => (i === 0 ? c : `${acc}${seps[i - 1]}${c}`),
          "",
        ),
      ),
  );

const wrapShellArb = (inner: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc.oneof(
    inner,
    inner.map((c) => `bash -c "${c.replaceAll('"', '\\"')}"`),
    inner.map((c) => `sh -c '${c.replaceAll("'", "")}'`),
    inner.map((c) => `( ${c} )`),
    fc.tuple(envPrefixArb, inner).map(([e, c]) => `${e}${c}`),
  );

describe("telemetry/protocol/command-shape fast-check properties", () => {
  test("never throws and keeps head/sub whitespace-free and bounded on arbitrary strings", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        const shape = commandShape(raw);
        expect(WS_OR_CTRL_RE.test(shape.head)).toBe(false);
        expect(WS_OR_CTRL_RE.test(shape.sub)).toBe(false);
        expect(shape.head.length).toBeLessThanOrEqual(raw.length);
        expect(shape.sub.length).toBeLessThanOrEqual(raw.length);
        expect(shape.segments).toBeGreaterThanOrEqual(0);
        expect(shape.gate_run === 0 || shape.gate_run === 1).toBe(true);
        const bypass = detectGateBypass(raw, shape.head);
        expect(bypass === 0 || bypass === 1).toBe(true);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  test("generated non-empty shell pipelines always have segments >= 1 and sorted verification_kinds", () => {
    fc.assert(
      fc.property(wrapShellArb(shellPipelineArb), (cmd) => {
        const shape = commandShape(cmd);
        expect(shape.segments).toBeGreaterThanOrEqual(1);
        expect(WS_OR_CTRL_RE.test(shape.head)).toBe(false);
        expect(WS_OR_CTRL_RE.test(shape.sub)).toBe(false);
        const sorted = [...shape.verification_kinds].sort();
        expect(shape.verification_kinds).toEqual(sorted);
        expect(new Set(shape.verification_kinds).size).toBe(
          shape.verification_kinds.length,
        );
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  test("gate_bypass === 1 holds under env prefixes, wrappers, and shell -c around bypass flags", () => {
    const bypassCoreArb = fc.constantFrom(
      "git commit --no-verify -m ok",
      "git push --no-verify origin main",
      "git commit --no-gpg-sign -m ok",
      "HUSKY=0 git commit -m ok",
      "SKIP=ruff git commit -m ok",
    );
    const wrappedBypassArb = fc.oneof(
      fc
        .tuple(envPrefixArb, wrapperArb, bypassCoreArb)
        .map(([e, w, c]) => `${e}${w}${c}`),
      fc
        .tuple(envPrefixArb, bypassCoreArb)
        .map(([e, c]) => `${e}bash -c "${c}"`),
      fc.tuple(envPrefixArb, bypassCoreArb).map(([e, c]) => `${e}sh -c '${c}'`),
      fc.tuple(bypassCoreArb).map(([c]) => `cd /tmp && ${c}`),
    );
    fc.assert(
      fc.property(wrappedBypassArb, (cmd) => {
        const shape = commandShape(cmd);
        expect(detectGateBypass(cmd, shape.head)).toBe(1);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  test("test runners classify unit_test under wrappers and canonical head/sub normalization is idempotent", () => {
    const runnerArb = fc.constantFrom("pytest -q", "bun test", "cargo test");
    const wrappedRunnerArb = fc.oneof(
      fc
        .tuple(envPrefixArb, wrapperArb, runnerArb)
        .map(([e, w, c]) => `${e}${w}${c}`),
      runnerArb.map((c) => `bash -c "${c}"`),
      runnerArb.map((c) => `sh -c '${c}'`),
      runnerArb.map((c) => `cd repo && ${c}`),
    );
    fc.assert(
      fc.property(wrappedRunnerArb, (cmd) => {
        const shape = commandShape(cmd);
        expect(shape.verification_kinds).toContain("unit_test");
        expect(shape.head.length).toBeGreaterThan(0);

        const canonical = shape.sub ? `${shape.head} ${shape.sub}` : shape.head;
        const again = commandShape(canonical);
        expect(again.head).toBe(shape.head);
        expect(again.sub).toBe(shape.sub);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});
