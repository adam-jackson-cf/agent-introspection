/**
 * Zero-dependency LCS-based unified diff generator matching Python
 * `difflib.unified_diff` for small configuration files.
 */

interface DiffOp {
  readonly kind: "equal" | "delete" | "insert";
  readonly line: string;
  readonly oldIndex: number;
  readonly newIndex: number;
}

function splitKeepEnds(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [];
  return matches.filter((part) => part.length > 0);
}

function buildLcsTable(
  a: readonly string[],
  b: readonly string[],
): Uint32Array[] {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: Uint32Array[] = Array.from(
    { length: rows },
    () => new Uint32Array(cols),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] =
        a[i] === b[j]
          ? nextRow[j + 1]! + 1
          : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }
  return dp;
}

function computeOps(a: readonly string[], b: readonly string[]): DiffOp[] {
  const dp = buildLcsTable(a, b);
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: "equal", line: a[i]!, oldIndex: i, newIndex: j });
      i += 1;
      j += 1;
    } else if (
      j < b.length &&
      (i === a.length || dp[i]![j + 1]! >= dp[i + 1]![j]!)
    ) {
      ops.push({ kind: "insert", line: b[j]!, oldIndex: i, newIndex: j });
      j += 1;
    } else {
      ops.push({ kind: "delete", line: a[i]!, oldIndex: i, newIndex: j });
      i += 1;
    }
  }
  return ops;
}

function formatRange(start: number, count: number): string {
  const beginning = count === 0 ? start : start + 1;
  if (count === 1) return String(beginning);
  return `${beginning},${count}`;
}

function groupHunks(
  ops: readonly DiffOp[],
  context: number,
): readonly (readonly [number, number])[] {
  const changed: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.kind !== "equal") changed.push(idx);
  }
  if (changed.length === 0) return [];
  const hunks: [number, number][] = [];
  let start = Math.max(0, changed[0]! - context);
  let end = Math.min(ops.length, changed[0]! + context + 1);
  for (let k = 1; k < changed.length; k += 1) {
    const nextStart = Math.max(0, changed[k]! - context);
    const nextEnd = Math.min(ops.length, changed[k]! + context + 1);
    if (nextStart <= end) {
      end = Math.max(end, nextEnd);
    } else {
      hunks.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  hunks.push([start, end]);
  return hunks;
}

function renderHunk(slice: readonly DiffOp[]): string {
  const first = slice[0]!;
  let oldCount = 0;
  let newCount = 0;
  const body: string[] = [];
  for (const op of slice) {
    const prefix = op.kind === "equal" ? " " : op.kind === "delete" ? "-" : "+";
    if (op.kind !== "insert") oldCount += 1;
    if (op.kind !== "delete") newCount += 1;
    body.push(`${prefix}${op.line}`);
  }
  const header = `@@ -${formatRange(first.oldIndex, oldCount)} +${formatRange(first.newIndex, newCount)} @@\n`;
  return header + body.join("");
}

/** Generate a standard unified diff string between two file versions. */
export function unifiedDiff(
  before: string,
  after: string,
  filePath: string,
  context = 3,
): string {
  if (before === after) return "";
  const a = splitKeepEnds(before);
  const b = splitKeepEnds(after);
  const ops = computeOps(a, b);
  const hunks = groupHunks(ops, context);
  if (hunks.length === 0) return "";
  const out = [`--- ${filePath}\n`, `+++ ${filePath}\n`];
  for (const [start, end] of hunks) {
    out.push(renderHunk(ops.slice(start, end)));
  }
  return out.join("");
}
