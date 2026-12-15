import type { Row } from "../contracts";
import { fmtCount, fmtPct, fmtTokens, maybe, num } from "../format";
import { DonutBreakdown, type DonutSlice } from "./DonutBreakdown";

const JEV_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
];

export function CostClassDonut({
  items,
}: {
  items: {
    key: string;
    label: string;
    color: string;
    totalTokens: number;
    sharePct: number;
    tokensPerTask: number | null;
    tasks: number;
  }[];
}) {
  if (items.length === 0) return null;
  const totalTokens = items.reduce((sum, i) => sum + i.totalTokens, 0);
  const slices: DonutSlice[] = items.map((i) => ({
    id: i.key,
    label: i.label,
    value: i.totalTokens,
    sharePct: i.sharePct,
    color: i.color,
    valueText: fmtTokens(i.totalTokens),
    secondaryText:
      i.tokensPerTask !== null ? `${fmtTokens(i.tokensPerTask)}/task` : "—",
    secondarySub: `${fmtCount(i.tasks)} tasks`,
  }));
  return (
    <div className="tv-visual-block">
      <DonutBreakdown
        slices={slices}
        centerValue={fmtTokens(totalTokens)}
        centerCaption="total tokens"
        itemHeader="Bucket class"
        secondaryHeader="Tokens / task"
        ariaLabel="Token volume breakdown by bucket class"
      />
    </div>
  );
}

export function CostTierDonut({
  items,
}: {
  items: {
    key: string;
    label: string;
    color: string;
    totalTokens: number;
    sharePct: number;
    cacheHitRate: number | null;
    tasks: number;
  }[];
}) {
  if (items.length === 0) return null;
  const totalTokens = items.reduce((sum, i) => sum + i.totalTokens, 0);
  const slices: DonutSlice[] = items.map((i) => ({
    id: i.key,
    label: i.label,
    value: i.totalTokens,
    sharePct: i.sharePct,
    color: i.color,
    valueText: fmtTokens(i.totalTokens),
    secondaryText: i.cacheHitRate !== null ? fmtPct(i.cacheHitRate) : "—",
    secondarySub: `${fmtCount(i.tasks)} tasks`,
  }));
  return (
    <div className="tv-visual-block">
      <DonutBreakdown
        slices={slices}
        centerValue={fmtTokens(totalTokens)}
        centerCaption="total tokens"
        itemHeader="Service tier"
        secondaryHeader="Cache hit"
        ariaLabel="Token volume breakdown by service tier"
      />
    </div>
  );
}

export function PipelineJevDonut({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  const totalsByPrimitive = new Map<
    string,
    { count: number; firedSum: number; firedN: number }
  >();
  for (const row of rows) {
    const prim = String(row["primitive"] ?? "other") || "other";
    const evals = num(row["evaluated"]);
    if (evals <= 0) continue;
    const prev = totalsByPrimitive.get(prim) ?? {
      count: 0,
      firedSum: 0,
      firedN: 0,
    };
    const rate = maybe(row["fired_rate"]) ?? maybe(row["populated_rate"]);
    prev.count += evals;
    if (rate !== null) {
      prev.firedSum += rate * evals;
      prev.firedN += evals;
    }
    totalsByPrimitive.set(prim, prev);
  }
  const entries = [...totalsByPrimitive.entries()].toSorted(
    (a, b) => b[1].count - a[1].count,
  );
  const grandTotal = entries.reduce((sum, [, v]) => sum + v.count, 0);
  if (grandTotal <= 0) return null;
  const slices: DonutSlice[] = entries.map(([prim, stats], idx) => ({
    id: prim,
    label: prim.charAt(0).toUpperCase() + prim.slice(1),
    value: stats.count,
    sharePct: (stats.count / grandTotal) * 100,
    color: JEV_COLORS[idx % JEV_COLORS.length]!,
    valueText: `${fmtCount(stats.count)} evals`,
    secondaryText:
      stats.firedN > 0 ? fmtPct(stats.firedSum / stats.firedN) : "—",
    secondarySub: prim === "binary" ? "avg fired" : "avg populated",
  }));
  return (
    <div className="tv-visual-block">
      <DonutBreakdown
        slices={slices}
        centerValue={fmtCount(grandTotal)}
        centerCaption="evaluations"
        itemHeader="Judgment primitive"
        secondaryHeader="Coverage / fired"
        ariaLabel="Jev judgment evaluations by primitive"
      />
    </div>
  );
}
