/**
 * Structural JSON comparator with float tolerance, path normalizers, and explicit
 * known-drift tracking for Stage 1 Python-to-TypeScript differential testing.
 *
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

export interface KnownDrift {
  readonly id: string;
  readonly suite: string;
  readonly path: string;
  readonly reason: string;
}

export interface DiffEntry {
  readonly path: string;
  readonly kind: "type" | "value" | "missing" | "extra" | "length";
  readonly expected: unknown;
  readonly actual: unknown;
  readonly allowedBy?: string;
}

export interface CompareOptions {
  readonly suite?: string;
  readonly floatEpsilon?: number;
  readonly ignorePaths?: ReadonlySet<string>;
  readonly normalizeString?: (value: string, path: string) => string;
  readonly knownDrifts?: readonly KnownDrift[];
}

export interface CompareResult {
  readonly matched: boolean;
  readonly diffs: readonly DiffEntry[];
  readonly allowedDrifts: readonly DiffEntry[];
}

interface WalkContext {
  readonly suite: string;
  readonly floatEpsilon: number;
  readonly ignorePaths: ReadonlySet<string>;
  readonly normalizeString:
    ((value: string, path: string) => string) | undefined;
  readonly driftMap: ReadonlyMap<string, KnownDrift>;
  readonly diffs: DiffEntry[];
  readonly allowedDrifts: DiffEntry[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recordDiff(ctx: WalkContext, entry: DiffEntry): void {
  const drift = ctx.driftMap.get(entry.path);
  if (drift) {
    ctx.allowedDrifts.push({ ...entry, allowedBy: drift.id });
    return;
  }
  ctx.diffs.push(entry);
}

function compareNumbers(
  ctx: WalkContext,
  path: string,
  expected: number,
  actual: number,
): void {
  if (Number.isNaN(expected) && Number.isNaN(actual)) return;
  if (expected === actual) return;
  const bothInts = Number.isInteger(expected) && Number.isInteger(actual);
  if (!bothInts && Math.abs(expected - actual) <= ctx.floatEpsilon) return;
  recordDiff(ctx, { path, kind: "value", expected, actual });
}

function compareArrays(
  ctx: WalkContext,
  path: string,
  expected: readonly unknown[],
  actual: readonly unknown[],
): void {
  if (expected.length !== actual.length) {
    recordDiff(ctx, {
      path,
      kind: "length",
      expected: expected.length,
      actual: actual.length,
    });
  }
  const limit = Math.min(expected.length, actual.length);
  for (let i = 0; i < limit; i += 1) {
    walk(ctx, `${path}[${i}]`, expected[i], actual[i]);
  }
}

function compareObjects(
  ctx: WalkContext,
  path: string,
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): void {
  const keys = [
    ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
  ].toSorted();
  for (const key of keys) {
    const childPath = `${path}.${key}`;
    if (ctx.ignorePaths.has(childPath)) continue;
    const inExp = Object.hasOwn(expected, key);
    const inAct = Object.hasOwn(actual, key);
    if (inExp && !inAct) {
      recordDiff(ctx, {
        path: childPath,
        kind: "missing",
        expected: expected[key],
        actual: undefined,
      });
    } else if (!inExp && inAct) {
      recordDiff(ctx, {
        path: childPath,
        kind: "extra",
        expected: undefined,
        actual: actual[key],
      });
    } else {
      walk(ctx, childPath, expected[key], actual[key]);
    }
  }
}

function compareStrings(
  ctx: WalkContext,
  path: string,
  expected: string,
  actual: string,
): void {
  const expStr = ctx.normalizeString
    ? ctx.normalizeString(expected, path)
    : expected;
  const actStr = ctx.normalizeString
    ? ctx.normalizeString(actual, path)
    : actual;
  if (expStr !== actStr) {
    recordDiff(ctx, {
      path,
      kind: "value",
      expected: expStr,
      actual: actStr,
    });
  }
}

function compareContainers(
  ctx: WalkContext,
  path: string,
  expected: unknown,
  actual: unknown,
): boolean {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    compareArrays(ctx, path, expected, actual);
    return true;
  }
  if (isPlainObject(expected) && isPlainObject(actual)) {
    compareObjects(ctx, path, expected, actual);
    return true;
  }
  return false;
}

function walk(
  ctx: WalkContext,
  path: string,
  expected: unknown,
  actual: unknown,
): void {
  if (ctx.ignorePaths.has(path) || expected === actual) return;
  if (typeof expected === "number" && typeof actual === "number") {
    compareNumbers(ctx, path, expected, actual);
  } else if (typeof expected === "string" && typeof actual === "string") {
    compareStrings(ctx, path, expected, actual);
  } else if (!compareContainers(ctx, path, expected, actual)) {
    recordDiff(ctx, { path, kind: "type", expected, actual });
  }
}

export function compareJson(
  expected: unknown,
  actual: unknown,
  options: CompareOptions = {},
): CompareResult {
  const suite = options.suite ?? "";
  const driftMap = new Map<string, KnownDrift>();
  for (const drift of options.knownDrifts ?? []) {
    if (!suite || drift.suite === suite) {
      driftMap.set(drift.path, drift);
    }
  }
  const ctx: WalkContext = {
    suite,
    floatEpsilon: options.floatEpsilon ?? 1e-6,
    ignorePaths: options.ignorePaths ?? new Set<string>(),
    normalizeString: options.normalizeString,
    driftMap,
    diffs: [],
    allowedDrifts: [],
  };
  walk(ctx, "$", expected, actual);
  return {
    matched: ctx.diffs.length === 0,
    diffs: ctx.diffs,
    allowedDrifts: ctx.allowedDrifts,
  };
}

export function formatDiffs(diffs: readonly DiffEntry[], limit = 20): string {
  const shown = diffs.slice(0, limit).map((diff) => {
    const exp = JSON.stringify(diff.expected);
    const act = JSON.stringify(diff.actual);
    return `  ${diff.path} (${diff.kind}): expected ${exp}, got ${act}`;
  });
  if (diffs.length > limit) {
    shown.push(`  ... and ${diffs.length - limit} more diffs`);
  }
  return shown.join("\n");
}
