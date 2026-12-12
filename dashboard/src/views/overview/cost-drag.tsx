import { useState, type KeyboardEvent } from "react";
import type { Row, ViewId } from "../../contracts";
import {
  failedSources,
  HoverTip,
  Panel,
  PanelError,
  Section,
  SnapshotHorizonNote,
  ThemeIconBadge,
  unavailableDataset,
  UnavailableCoverageNotice,
  useView,
  ViewLink,
} from "../../components";
import { fmtCount, fmtPct, fmtPp, fmtTokens, num } from "../../format";

type CostFocus = "work" | "drivers" | "drag";
type WorkMetric = "tokens" | "time";
type WorkScope = "all" | "classified";
type CostTrendKind =
  | "worsening"
  | "improving"
  | "rising"
  | "falling"
  | "stable"
  | "low_history";

type CostTrend = {
  kind: CostTrendKind;
  label: string;
  deltaText: string;
  tip: string;
};

const WORK_TYPE_META: Record<
  string,
  { label: string; color: string; desc: string }
> = {
  continue: {
    label: "Multi-turn continue",
    color: "var(--color-cat-1)",
    desc: "Follow-up continuation prompts carrying existing work forward.",
  },
  feature: {
    label: "Feature build",
    color: "var(--color-cat-2)",
    desc: "Implementing new capabilities, UI flows, or endpoints.",
  },
  bugfix: {
    label: "Bugfix & debugging",
    color: "var(--color-cat-6)",
    desc: "Diagnosing and fixing broken behaviour or failing checks.",
  },
  ops: {
    label: "Ops & tooling",
    color: "var(--color-cat-4)",
    desc: "CI, git, environment setup, scripts, and operational tasks.",
  },
  docs: {
    label: "Docs & writing",
    color: "var(--color-cat-3)",
    desc: "Documentation, specs, guides, and written summaries.",
  },
  review: {
    label: "Code review",
    color: "var(--color-cat-5)",
    desc: "Reviewing diffs, audits, and quality inspections.",
  },
  investigate: {
    label: "Investigation",
    color: "var(--color-cat-7)",
    desc: "Researching codebases, logs, telemetry, or architecture.",
  },
  refactor: {
    label: "Refactoring",
    color: "var(--color-cat-8)",
    desc: "Restructuring existing code without changing external behaviour.",
  },
  __unlabelled__: {
    label: "Unlabelled / automated",
    color: "var(--color-axis)",
    desc: "Tasks without a prompt work-type label (automated prompts or awaiting classification), shown so shares reflect 100% of token volume.",
  },
};

const THEME_BAR_COLOR: Record<ViewId, string> = {
  overview: "var(--color-primary)",
  verification: "var(--color-theme-verification)",
  instruction: "var(--color-theme-instruction)",
  tools: "var(--color-theme-tools)",
  models: "var(--color-theme-models)",
  context: "var(--color-theme-context)",
  friction: "var(--color-theme-friction)",
  cost: "var(--color-theme-cost)",
  safety: "var(--color-theme-safety)",
  pipeline: "var(--color-theme-pipeline)",
};

const FALLBACK_SLICE_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
];

const COST_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Token volume by work type:</strong> interactive whole-portfolio
      donut with mix-shift trends (<strong>Rising</strong>,{" "}
      <strong>Stable</strong>, <strong>Falling</strong>) vs. the preceding
      baseline.
    </li>
    <li>
      <strong>Time &amp; rework drag:</strong> interactive wall-time share donut
      paired with per-project wall time/task trend, recovery drag, and error
      loops.
    </li>
    <li>
      <strong>Theme cost drivers:</strong> portfolio totals strip plus
      calibrated 0–100% bars showing token volume share, trend vs. prior
      baseline (<strong>Worsening</strong>, <strong>Stable</strong>,{" "}
      <strong>Improving</strong>), and clean-task multipliers.
    </li>
  </ul>
);

const COST_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      Work-type and theme-driver breakdowns compare the selected UTC window
      against the preceding baseline window (up to 42 prior days within the
      90-day snapshot horizon).
    </li>
    <li>
      Theme drivers are non-exclusive (one long task can both load instructions
      and hit a cache cliff), so each bar measures the share of total portfolio
      token volume touching that lever.
    </li>
  </ul>
);

const COST_TREND_TIP =
  "Compares the selected window against the preceding baseline (up to 42 prior days). Requires at least 5 tasks in both periods and a >=2.0 pp (or >=20% duration) shift to leave Stable.";

const fmtDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  const mins = seconds / 60;
  if (mins < 60) return `${mins.toFixed(1)}m`;
  return `${(mins / 60).toFixed(1)}h`;
};

const fmtSignedPp = (diff: number): string =>
  `${diff > 0 ? "+" : ""}${fmtPp(diff)}`;

const isSignificantShareShift = (diff: number, priorPct: number): boolean => {
  const abs = Math.abs(diff);
  if (abs >= 5.0) return true;
  const rel = priorPct > 0.5 ? abs / priorPct : 1;
  return abs >= 2.0 && rel >= 0.15;
};

function classifyShareTrend(opts: {
  recentPct: number;
  priorPct: number | null;
  recentN: number;
  priorN: number;
  neutral: boolean;
}): CostTrend {
  if (opts.priorPct === null || opts.recentN < 5 || opts.priorN < 5) {
    return {
      kind: "low_history",
      label: "Low history",
      deltaText: "",
      tip: "Not enough prior baseline volume (< 5 tasks) to classify a shift.",
    };
  }
  const diff = opts.recentPct - opts.priorPct;
  const deltaText = fmtSignedPp(diff);
  const tip = `${fmtPct(opts.recentPct)} now vs ${fmtPct(opts.priorPct)} prior (${deltaText}).`;
  if (!isSignificantShareShift(diff, opts.priorPct)) {
    return { kind: "stable", label: "Stable", deltaText, tip };
  }
  if (opts.neutral) {
    return diff > 0
      ? { kind: "rising", label: "Rising", deltaText, tip }
      : { kind: "falling", label: "Falling", deltaText, tip };
  }
  return diff > 0
    ? { kind: "worsening", label: "Worsening", deltaText, tip }
    : { kind: "improving", label: "Improving", deltaText, tip };
}

function classifyTimeTrend(opts: {
  recentSec: number;
  priorSec: number | null;
  recentTasks: number;
  priorTasks: number;
}): CostTrend {
  if (
    opts.priorSec === null ||
    opts.priorSec <= 0 ||
    opts.recentTasks < 5 ||
    opts.priorTasks < 5
  ) {
    return {
      kind: "low_history",
      label: "Low history",
      deltaText: "",
      tip: "Not enough prior baseline tasks (< 5) to classify a duration shift.",
    };
  }
  const diff = opts.recentSec - opts.priorSec;
  const ratio = diff / opts.priorSec;
  const pctText = `${ratio > 0 ? "+" : ""}${(ratio * 100).toFixed(0)}%`;
  const tip = `${fmtDuration(opts.recentSec)}/task now vs ${fmtDuration(opts.priorSec)}/task prior (${pctText}).`;
  if (Math.abs(ratio) < 0.2 || Math.abs(diff) < 15) {
    return { kind: "stable", label: "Stable", deltaText: pctText, tip };
  }
  return diff > 0
    ? { kind: "worsening", label: "Worsening", deltaText: pctText, tip }
    : { kind: "improving", label: "Improving", deltaText: pctText, tip };
}

const COST_TREND_GLYPH: Record<CostTrendKind, string> = {
  worsening: "↑",
  improving: "↓",
  rising: "↑",
  falling: "↓",
  stable: "→",
  low_history: "·",
};

function CostTrendBadge({ trend }: { trend: CostTrend }) {
  return (
    <HoverTip align="left" tip={trend.tip}>
      <span
        className={`trend-chip trend-chip-compact cost-trend-${trend.kind}`}
        tabIndex={0}
      >
        <span className="cost-trend-glyph" aria-hidden="true">
          {COST_TREND_GLYPH[trend.kind]}
        </span>
        {trend.label}
      </span>
    </HoverTip>
  );
}

export type ThemeDriverRow = {
  id: string;
  label: string;
  meaning: string;
  theme: ViewId;
  tokens: number;
  sharePct: number;
  priorSharePct: number | null;
  trend: CostTrend;
  tasks: number;
  multiplier: number | null;
  detailText: string;
  durationSeconds?: number | undefined;
  topBucket: string;
  topDetail: string;
};

type TopBucketHit = { bucket: string; text: string };

function topBucketByField(
  rows: Row[],
  field: string,
  fmt: (v: number) => string,
): TopBucketHit {
  let best = { bucket: "", val: 0 };
  for (const row of rows) {
    const val = num(row[field]);
    const bucket = String(row["project_bucket"] ?? "");
    if (bucket && val > best.val) best = { bucket, val };
  }
  return { bucket: best.bucket, text: best.val > 0 ? fmt(best.val) : "" };
}

function calcMultiplier(
  hitTok: number,
  hitTasks: number,
  cleanTok: number,
  cleanTasks: number,
): number | null {
  if (hitTasks < 3 || cleanTasks < 3 || cleanTok <= 0) return null;
  const ratio = hitTok / hitTasks / (cleanTok / cleanTasks);
  return Number.isFinite(ratio) && ratio >= 1.1 ? ratio : null;
}

function multDetail(tasks: number, mult: number | null): string {
  const base = `${fmtCount(tasks)} tasks`;
  return mult ? `${base} · ${mult.toFixed(1)}×/task` : base;
}

function collectDriverLeaders(projectRows: Row[]) {
  return {
    cliff: topBucketByField(
      projectRows,
      "cache_cliff_tasks",
      (v) => `${fmtCount(v)} cliffs`,
    ),
    sub: topBucketByField(projectRows, "subagent_tokens", fmtTokens),
    comp: topBucketByField(
      projectRows,
      "compactions",
      (v) => `${fmtCount(v)} compactions`,
    ),
    instr: topBucketByField(
      projectRows,
      "instruction_load_calls",
      (v) => `${fmtCount(v)} loads`,
    ),
    corr: topBucketByField(
      projectRows,
      "assistant_correction_tasks",
      (v) => `${fmtCount(v)} corrections`,
    ),
    rec: topBucketByField(projectRows, "failure_recovery_tokens", fmtTokens),
    err: topBucketByField(projectRows, "errored_tokens", fmtTokens),
    verify: topBucketByField(
      projectRows,
      "verify_calls",
      (v) => `${fmtCount(v)} verify calls`,
    ),
  };
}

type DriverCandidate = Omit<
  ThemeDriverRow,
  "sharePct" | "priorSharePct" | "trend"
> & {
  priorTokens: number;
  priorDurationSeconds?: number | undefined;
};

function verificationDetailText(tasks: number, seconds: number): string {
  const parts: string[] = [];
  if (tasks > 0) parts.push(`${fmtCount(tasks)} tasks`);
  if (seconds > 0) parts.push(`${fmtDuration(seconds)} verify`);
  return parts.join(" · ") || "0 tasks";
}

function buildDriverCandidates(
  summary: Row,
  leaders: ReturnType<typeof collectDriverLeaders>,
): DriverCandidate[] {
  const cliffMult = calcMultiplier(
    num(summary["cliff_tokens"]),
    num(summary["cliff_tasks"]),
    num(summary["no_cliff_tokens"]),
    num(summary["no_cliff_tasks"]),
  );
  const compactMult = calcMultiplier(
    num(summary["compacted_tokens"]),
    num(summary["compacted_tasks"]),
    num(summary["no_compact_tokens"]),
    num(summary["no_compact_tasks"]),
  );
  const instrMult = calcMultiplier(
    num(summary["instr_tokens"]),
    num(summary["instr_tasks"]),
    num(summary["no_instr_tokens"]),
    num(summary["no_instr_tasks"]),
  );
  const verifyMult = calcMultiplier(
    num(summary["verify_tokens"]),
    num(summary["verify_tasks"]),
    num(summary["no_verify_tokens"]),
    num(summary["no_verify_tasks"]),
  );
  const verifySec = num(summary["verify_seconds"]);
  const verifyTasks = num(summary["verify_tasks"]);
  return [
    {
      id: "cache-cliffs",
      label: "Cache cliffs",
      meaning: "Tasks hit by a mid-session prompt-cache drop.",
      theme: "context",
      tokens: num(summary["cliff_tokens"]),
      priorTokens: num(summary["prior_cliff_tokens"]),
      tasks: num(summary["cliff_tasks"]),
      multiplier: cliffMult,
      detailText: multDetail(num(summary["cliff_tasks"]), cliffMult),
      topBucket: leaders.cliff.bucket,
      topDetail: leaders.cliff.text,
    },
    {
      id: "subagents",
      label: "Subagent delegation",
      meaning: "Tokens consumed by delegated subagent workers.",
      theme: "models",
      tokens: num(summary["subagent_tokens"]),
      priorTokens: num(summary["prior_subagent_tokens"]),
      tasks: num(summary["subagent_tasks"]),
      multiplier: null,
      detailText: `${fmtCount(num(summary["subagent_tasks"]))} delegated tasks`,
      topBucket: leaders.sub.bucket,
      topDetail: leaders.sub.text,
    },
    {
      id: "compactions",
      label: "Context compactions",
      meaning: "Tasks requiring explicit or inferred context compaction.",
      theme: "instruction",
      tokens: num(summary["compacted_tokens"]),
      priorTokens: num(summary["prior_compacted_tokens"]),
      tasks: num(summary["compacted_tasks"]),
      multiplier: compactMult,
      detailText: multDetail(num(summary["compacted_tasks"]), compactMult),
      topBucket: leaders.comp.bucket,
      topDetail: leaders.comp.text,
    },
    {
      id: "instructions",
      label: "Instruction & skill loads",
      meaning:
        "Token volume on tasks loading skills, AGENTS.md, or global rules.",
      theme: "instruction",
      tokens: num(summary["instr_tokens"]),
      priorTokens: num(summary["prior_instr_tokens"]),
      tasks: num(summary["instr_tasks"]),
      multiplier: instrMult,
      detailText: multDetail(num(summary["instr_tasks"]), instrMult),
      topBucket: leaders.instr.bucket,
      topDetail: leaders.instr.text,
    },
    {
      id: "corrections",
      label: "Corrected rework",
      meaning: "Token volume on tasks followed by a user correction prompt.",
      theme: "friction",
      tokens: num(summary["corr_tokens"]),
      priorTokens: num(summary["prior_corr_tokens"]),
      tasks: num(summary["corr_tasks"]),
      multiplier: null,
      detailText: `${fmtCount(num(summary["corr_tasks"]))} corrected tasks`,
      topBucket: leaders.corr.bucket,
      topDetail: leaders.corr.text,
    },
    {
      id: "recovery",
      label: "Failure recovery",
      meaning: "Tokens and time spent recovering after failed tool calls.",
      theme: "tools",
      tokens: num(summary["recovery_tokens"]),
      priorTokens: num(summary["prior_recovery_tokens"]),
      tasks: 0,
      multiplier: null,
      detailText: `${fmtDuration(num(summary["recovery_seconds"]))} recovery time`,
      topBucket: leaders.rec.bucket,
      topDetail: leaders.rec.text,
    },
    {
      id: "verification",
      label: "Verification",
      meaning:
        "Token volume and command runtime on tasks executing tests, linters, type checks, or pre-commit gates.",
      theme: "verification",
      tokens: num(summary["verify_tokens"]),
      priorTokens: num(summary["prior_verify_tokens"]),
      tasks: verifyTasks,
      multiplier: verifyMult,
      detailText: verificationDetailText(verifyTasks, verifySec),
      durationSeconds: verifySec,
      priorDurationSeconds: num(summary["prior_verify_seconds"]),
      topBucket: leaders.verify.bucket,
      topDetail: leaders.verify.text,
    },
    {
      id: "errored",
      label: "Errored task waste",
      meaning: "Tokens burned on root tasks that ended in a model error.",
      theme: "cost",
      tokens: num(summary["errored_tokens"]),
      priorTokens: num(summary["prior_errored_tokens"]),
      tasks: num(summary["errored_tasks"]),
      multiplier: null,
      detailText: `${fmtCount(num(summary["errored_tasks"]))} errored tasks`,
      topBucket: leaders.err.bucket,
      topDetail: leaders.err.text,
    },
  ];
}

function pctShare(numerator: number, denominator: number): number | null {
  return denominator > 0
    ? Math.min(100, (numerator / denominator) * 100)
    : null;
}

function scoreDriverCandidate(
  candidate: DriverCandidate,
  totals: {
    totalTokens: number;
    priorTokens: number;
    totalSec: number;
    priorSec: number;
    totalTasks: number;
    priorTasks: number;
  },
): ThemeDriverRow {
  const dur = candidate.durationSeconds ?? 0;
  const priorDur = candidate.priorDurationSeconds ?? 0;
  const useTimeFallback = candidate.tokens <= 0 && dur > 0;
  const sharePct =
    (useTimeFallback
      ? pctShare(dur, totals.totalSec)
      : pctShare(candidate.tokens, totals.totalTokens)) ?? 0;
  const priorSharePct = useTimeFallback
    ? pctShare(priorDur, totals.priorSec)
    : pctShare(candidate.priorTokens, totals.priorTokens);
  const trend = classifyShareTrend({
    recentPct: sharePct,
    priorPct: priorSharePct,
    recentN: totals.totalTasks,
    priorN: totals.priorTasks,
    neutral: false,
  });
  return { ...candidate, sharePct, priorSharePct, trend };
}

export function buildThemeCostDrivers(
  driverRows: Row[],
  projectRows: Row[],
): ThemeDriverRow[] {
  const summary = driverRows[0];
  if (!summary) return [];
  const totalTokens = num(summary["total_tokens"]);
  const totalSec = num(summary["total_duration_seconds"]);
  if (totalTokens <= 0 && totalSec <= 0) return [];
  const totals = {
    totalTokens,
    priorTokens: num(summary["prior_total_tokens"]),
    totalSec,
    priorSec: num(summary["prior_total_duration_seconds"]),
    totalTasks: num(summary["total_tasks"]),
    priorTasks: num(summary["prior_total_tasks"]),
  };
  const leaders = collectDriverLeaders(projectRows);
  return buildDriverCandidates(summary, leaders)
    .filter((c) => c.tokens > 0 || (c.durationSeconds ?? 0) > 0)
    .map((c) => scoreDriverCandidate(c, totals))
    .toSorted((a, b) => b.tokens - a.tokens || b.sharePct - a.sharePct);
}

export function pickHighlightCostDriver(
  driverRows: Row[],
  projectRows: Row[],
): ThemeDriverRow | undefined {
  const drivers = buildThemeCostDrivers(driverRows, projectRows);
  const actionable = drivers.filter(
    (d) => d.id !== "instructions" && d.id !== "verification",
  );
  return actionable[0] ?? drivers[0];
}

const sumField = (rows: Row[], field: string): number =>
  rows.reduce((s, r) => s + num(r[field]), 0);

function summarizePortfolioCost(driverRows: Row[], projectRows: Row[]) {
  const s = driverRows[0];
  const totalTokens = s
    ? num(s["total_tokens"])
    : sumField(projectRows, "total_tokens");
  const totalTasks = s ? num(s["total_tasks"]) : sumField(projectRows, "tasks");
  const totalSec = s
    ? num(s["total_duration_seconds"])
    : sumField(projectRows, "duration_seconds");
  const recSec = s
    ? num(s["recovery_seconds"])
    : sumField(projectRows, "failure_recovery_seconds");
  const recTok = s
    ? num(s["recovery_tokens"])
    : sumField(projectRows, "failure_recovery_tokens");
  return { totalTokens, totalTasks, totalSec, recSec, recTok };
}

function CostWholeSummary({
  driverRows,
  projectRows,
}: {
  driverRows: Row[];
  projectRows: Row[];
}) {
  const { totalTokens, totalTasks, totalSec, recSec, recTok } =
    summarizePortfolioCost(driverRows, projectRows);
  const topDriver = pickHighlightCostDriver(driverRows, projectRows);
  if (totalTokens <= 0 && totalSec <= 0) return null;
  const tokPerTask = totalTasks > 0 ? totalTokens / totalTasks : 0;
  const secPerTask = totalTasks > 0 ? totalSec / totalTasks : 0;
  const recPct = totalSec > 0 ? (recSec / totalSec) * 100 : 0;
  return (
    <div className="aa-whole-strip" aria-label="Portfolio cost summary">
      <div className="aa-whole-stat">
        <HoverTip
          align="left"
          underline
          tip="Total input + output tokens (including cache reads and writes) across all completed tasks in the selected range and filters."
        >
          <span className="aa-whole-kicker" tabIndex={0}>
            Total token volume
          </span>
        </HoverTip>
        <strong className="aa-whole-val">
          {fmtTokens(totalTokens)} tokens
        </strong>
        <span className="aa-drag-sub">
          {fmtCount(totalTasks)} tasks · {fmtTokens(tokPerTask)}/task
        </span>
      </div>
      <div className="aa-whole-stat">
        <HoverTip
          align="left"
          underline
          tip="Total elapsed wall-clock duration across all tasks in scope, plus average wall time per task."
        >
          <span className="aa-whole-kicker" tabIndex={0}>
            Total wall time
          </span>
        </HoverTip>
        <strong className="aa-whole-val">{fmtDuration(totalSec)}</strong>
        <span className="aa-drag-sub">{fmtDuration(secPerTask)}/task avg</span>
      </div>
      <div className="aa-whole-stat">
        <HoverTip
          align="left"
          underline
          tip="Largest non-baseline theme cost driver as a share of total token volume. Excludes normal instruction & skill loads."
        >
          <span className="aa-whole-kicker" tabIndex={0}>
            Top actionable lever
          </span>
        </HoverTip>
        <strong className="aa-whole-val">
          {topDriver ? fmtPct(topDriver.sharePct) : "—"}
        </strong>
        <span className="aa-drag-sub">
          {topDriver
            ? `${topDriver.label} (${fmtTokens(topDriver.tokens)}) · excl.\u00a0baseline`
            : "No theme drivers in scope"}
        </span>
      </div>
      <div className="aa-whole-stat">
        <HoverTip
          align="right"
          underline
          tip="Wall time and tokens spent recovering immediately after failed tool calls before normal progress resumes."
        >
          <span className="aa-whole-kicker" tabIndex={0}>
            Failure recovery drag
          </span>
        </HoverTip>
        <strong className="aa-whole-val">{fmtDuration(recSec)}</strong>
        <span className="aa-drag-sub">
          {fmtPct(recPct)} of time · {fmtTokens(recTok)} tokens
        </span>
      </div>
    </div>
  );
}

type WorkSlice = {
  key: string;
  label: string;
  desc: string;
  color: string;
  tasks: number;
  tokens: number;
  durationSec: number;
  tokensPerTask: number;
  secPerTask: number;
  topProject: string;
  sharePct: number;
  priorSharePct: number | null;
  trend: CostTrend;
  unlabelled: boolean;
};

function resolveWorkMeta(key: string, idx: number) {
  const meta = WORK_TYPE_META[key];
  return {
    label: meta?.label ?? key.replaceAll("_", " "),
    desc: meta?.desc ?? "Classified prompt work category.",
    color:
      meta?.color ?? FALLBACK_SLICE_COLORS[idx % FALLBACK_SLICE_COLORS.length]!,
  };
}

function toWorkSlice(opts: {
  row: Row;
  idx: number;
  metric: WorkMetric;
  totalVal: number;
  priorTotalVal: number;
}): WorkSlice {
  const { row, idx, metric, totalVal, priorTotalVal } = opts;
  const rawKey = String(row["task_type"] ?? "").trim();
  const isUnlabelled = rawKey === "";
  const key = isUnlabelled ? "__unlabelled__" : rawKey;
  const meta = resolveWorkMeta(key, idx);
  const tokens = num(row["total_tokens"]);
  const durationSec = num(row["duration_seconds"]);
  const val = metric === "tokens" ? tokens : durationSec;
  const priorVal =
    metric === "tokens"
      ? num(row["prior_tokens"])
      : num(row["prior_duration_seconds"]);
  const sharePct = totalVal > 0 ? (val / totalVal) * 100 : 0;
  const priorSharePct =
    priorTotalVal > 0 ? (priorVal / priorTotalVal) * 100 : null;
  const trend = classifyShareTrend({
    recentPct: sharePct,
    priorPct: priorSharePct,
    recentN: num(row["tasks"]),
    priorN: num(row["prior_tasks"]),
    neutral: true,
  });
  return {
    key,
    ...meta,
    tasks: num(row["tasks"]),
    tokens,
    durationSec,
    tokensPerTask: num(row["tokens_per_task"]),
    secPerTask: num(row["seconds_per_task"]),
    topProject: String(row["top_project"] ?? ""),
    sharePct,
    priorSharePct,
    trend,
    unlabelled: isUnlabelled,
  };
}

export function buildWorkSlices(
  rows: Row[],
  metric: WorkMetric,
  scope: WorkScope,
): { slices: WorkSlice[]; totalVal: number; totalTasks: number } {
  const filtered =
    scope === "classified"
      ? rows.filter((r) => String(r["task_type"] ?? "").trim() !== "")
      : rows;
  const valKey = metric === "tokens" ? "total_tokens" : "duration_seconds";
  const priorKey =
    metric === "tokens" ? "prior_tokens" : "prior_duration_seconds";
  const totalVal = sumField(filtered, valKey);
  const priorTotalVal = sumField(filtered, priorKey);
  const totalTasks = sumField(filtered, "tasks");
  const slices: WorkSlice[] = filtered
    .map((row, idx) =>
      toWorkSlice({ row, idx, metric, totalVal, priorTotalVal }),
    )
    .filter((s) => s.tasks > 0)
    .toSorted((a, b) => {
      if (a.unlabelled !== b.unlabelled) return a.unlabelled ? 1 : -1;
      return metric === "tokens"
        ? b.tokens - a.tokens
        : b.durationSec - a.durationSec;
    });
  return { slices, totalVal, totalTasks };
}

function WorkDonutSvg({
  slices,
  metric,
  scope,
  totalValue,
  totalTasks,
  activeKey,
  onHover,
}: {
  slices: WorkSlice[];
  metric: WorkMetric;
  scope: WorkScope;
  totalValue: number;
  totalTasks: number;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const fmtVal = (tok: number, sec: number) =>
    metric === "tokens" ? fmtTokens(tok) : fmtDuration(sec);
  const centerTop = active
    ? fmtVal(active.tokens, active.durationSec)
    : metric === "tokens"
      ? fmtTokens(totalValue)
      : fmtDuration(totalValue);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct, 0)}`
    : scope === "all"
      ? `${fmtCount(totalTasks)} tasks`
      : `${fmtCount(totalTasks)} classified`;
  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Portfolio token volume breakdown by work type (${centerTop})`}
      >
        <circle
          cx={106}
          cy={106}
          r={radius}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={stroke}
        />
        {slices.map((s) => {
          const frac = s.sharePct / 100;
          const dash = Math.max(1.5, frac * circ - 1.4);
          const dashOffset = -offset;
          offset += frac * circ;
          const dimmed = activeKey !== null && activeKey !== s.key;
          return (
            <circle
              key={s.key}
              cx={106}
              cy={106}
              r={radius}
              fill="none"
              stroke={s.color}
              strokeWidth={activeKey === s.key ? stroke + 4 : stroke}
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 106 106)"
              opacity={dimmed ? 0.28 : 1}
              className="aa-donut-slice"
              onMouseEnter={() => onHover(s.key)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="aa-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span>{centerSub}</span>
      </div>
    </div>
  );
}

function WorkTypeRow({
  slice,
  metric,
  active,
  onHover,
}: {
  slice: WorkSlice;
  metric: WorkMetric;
  active: boolean;
  onHover: (key: string | null) => void;
}) {
  return (
    <div
      className={
        active
          ? "aa-drag-row aa-work-row active"
          : slice.unlabelled
            ? "aa-drag-row aa-work-row is-unlabelled"
            : "aa-drag-row aa-work-row"
      }
      role="listitem"
      onMouseEnter={() => onHover(slice.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div className="aa-drag-label">
        <HoverTip align="left" tip={slice.desc}>
          <span className="theme-label-inline">
            <span
              className="theme-icon-badge"
              style={{ background: slice.color }}
              aria-hidden="true"
            />
            <span className="aa-work-name">{slice.label}</span>
          </span>
        </HoverTip>
        <span className="aa-drag-sub">{fmtCount(slice.tasks)} tasks</span>
      </div>
      <span className="comet-col-state">
        <CostTrendBadge trend={slice.trend} />
      </span>
      <div className="aa-drag-val-stack">
        <span className="aa-drag-val">{fmtPct(slice.sharePct, 0)}</span>
        {slice.priorSharePct !== null && (
          <span className="aa-drag-sub">
            prior {fmtPct(slice.priorSharePct, 0)}
          </span>
        )}
      </div>
      <span className="aa-drag-val">
        {metric === "tokens"
          ? fmtTokens(slice.tokens)
          : fmtDuration(slice.durationSec)}
      </span>
      <span className="aa-drag-val aa-drag-muted">
        {metric === "tokens"
          ? fmtTokens(slice.tokensPerTask)
          : fmtDuration(slice.secPerTask)}
      </span>
      <div className="aa-drag-label">
        {slice.topProject ? (
          <ViewLink
            view="cost"
            filterPatch={{ project_bucket: slice.topProject }}
            ariaLabel={`Open Cost for ${slice.topProject}`}
          >
            {slice.topProject}
          </ViewLink>
        ) : (
          <span className="pocket-empty">—</span>
        )}
      </div>
    </div>
  );
}

function workScopeSubtitle(opts: {
  scope: WorkScope;
  metric: WorkMetric;
  totalTasks: number;
  hasUnlabelled: boolean;
  classifiedPct: number | null;
}): string {
  const { scope, metric, totalTasks, hasUnlabelled, classifiedPct } = opts;
  if (scope === "all") {
    const shareNote =
      classifiedPct !== null && hasUnlabelled
        ? ` · ${fmtPct(classifiedPct)} classified, ${fmtPct(100 - classifiedPct)} unlabelled / automated`
        : "";
    return `Root tasks (${fmtCount(totalTasks)} tasks${shareNote})`;
  }
  const unit = metric === "tokens" ? "tokens" : "time";
  const shareNote =
    classifiedPct !== null ? ` · ${fmtPct(classifiedPct)} of root ${unit}` : "";
  return `Classified root tasks (${fmtCount(totalTasks)} tasks${shareNote})`;
}

function WorkTypeSpendView({ rows }: { rows: Row[] }) {
  const [metric, setMetric] = useState<WorkMetric>("tokens");
  const [scope, setScope] = useState<WorkScope>("all");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const { slices, totalVal, totalTasks } = buildWorkSlices(rows, metric, scope);
  const hasUnlabelled = rows.some(
    (r) => String(r["task_type"] ?? "").trim() === "" && num(r["tasks"]) > 0,
  );
  const metricKey = metric === "tokens" ? "total_tokens" : "duration_seconds";
  const allMetricTotal = sumField(rows, metricKey);
  const classifiedMetricTotal = sumField(
    rows.filter((r) => String(r["task_type"] ?? "").trim() !== ""),
    metricKey,
  );
  const classifiedPct =
    allMetricTotal > 0 ? (classifiedMetricTotal / allMetricTotal) * 100 : null;
  if (slices.length === 0) {
    return (
      <p className="empty">
        No work-type token volume rows in the selected scope.
      </p>
    );
  }
  const subtitle = workScopeSubtitle({
    scope,
    metric,
    totalTasks,
    hasUnlabelled,
    classifiedPct,
  });
  return (
    <div className="aa-drag-block">
      <div className="aa-work-toolbar">
        <span className="aa-drag-sub">{subtitle}</span>
        <div className="aa-work-controls">
          {hasUnlabelled && (
            <div
              className="aa-segmented"
              role="group"
              aria-label="Token volume scope"
            >
              <button
                type="button"
                className={scope === "all" ? "aa-seg-btn active" : "aa-seg-btn"}
                aria-pressed={scope === "all"}
                onClick={() => setScope("all")}
              >
                All token volume
              </button>
              <button
                type="button"
                className={
                  scope === "classified" ? "aa-seg-btn active" : "aa-seg-btn"
                }
                aria-pressed={scope === "classified"}
                onClick={() => setScope("classified")}
              >
                Classified only
              </button>
            </div>
          )}
          <div className="aa-segmented" role="group" aria-label="Weight metric">
            <button
              type="button"
              className={
                metric === "tokens" ? "aa-seg-btn active" : "aa-seg-btn"
              }
              aria-pressed={metric === "tokens"}
              onClick={() => setMetric("tokens")}
            >
              By tokens
            </button>
            <button
              type="button"
              className={metric === "time" ? "aa-seg-btn active" : "aa-seg-btn"}
              aria-pressed={metric === "time"}
              onClick={() => setMetric("time")}
            >
              By time
            </button>
          </div>
        </div>
      </div>
      <div className="aa-work-layout">
        <WorkDonutSvg
          slices={slices}
          metric={metric}
          scope={scope}
          totalValue={totalVal}
          totalTasks={totalTasks}
          activeKey={activeKey}
          onHover={setActiveKey}
        />
        <div className="aa-drag-table" role="list">
          <div className="aa-drag-head aa-work-head">
            <span>Work type</span>
            <span>
              <HoverTip align="left" underline tip={COST_TREND_TIP}>
                <span tabIndex={0}>Trend</span>
              </HoverTip>
            </span>
            <span className="num">Share</span>
            <span className="num">
              {metric === "tokens" ? "Tokens" : "Wall time"}
            </span>
            <span className="num">Per task</span>
            <span>Top project</span>
          </div>
          {slices.map((s) => (
            <WorkTypeRow
              key={s.key}
              slice={s}
              metric={metric}
              active={activeKey === s.key}
              onHover={setActiveKey}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function ThemeDriversView({
  driverRows,
  projectRows,
}: {
  driverRows: Row[];
  projectRows: Row[];
}) {
  const drivers = buildThemeCostDrivers(driverRows, projectRows);
  const totalTokens = num(driverRows[0]?.["total_tokens"]);
  if (drivers.length === 0) {
    return (
      <p className="empty">No theme cost-driver rows in the selected scope.</p>
    );
  }
  return (
    <div className="aa-drag-block">
      <div className="aa-driver-note">
        Share of {fmtTokens(totalTokens)} total tokens — drivers can overlap on
        the same task, so percentages do not sum to 100%.
      </div>
      <div className="aa-drag-table" role="list">
        <div className="aa-drag-head aa-driver-head">
          <span>Theme driver</span>
          <span>
            <HoverTip align="left" underline tip={COST_TREND_TIP}>
              <span tabIndex={0}>Trend</span>
            </HoverTip>
          </span>
          <span className="aa-axis-head" aria-label="Scale 0% to 100%">
            <span className="aa-axis-mark" style={{ left: "0%" }}>
              0%
            </span>
            <span className="aa-axis-mark aa-axis-mid" style={{ left: "25%" }}>
              25%
            </span>
            <span className="aa-axis-mark aa-axis-mid" style={{ left: "50%" }}>
              50%
            </span>
            <span className="aa-axis-mark aa-axis-mid" style={{ left: "75%" }}>
              75%
            </span>
            <span className="aa-axis-mark aa-axis-end" style={{ right: "0%" }}>
              100%
            </span>
          </span>
          <span className="num">Token volume</span>
          <span>Top project</span>
        </div>
        {drivers.map((d) => (
          <div key={d.id} className="aa-drag-row aa-driver-row" role="listitem">
            <div className="aa-drag-label">
              <HoverTip align="left" tip={d.meaning}>
                <span className="theme-label-inline">
                  <ThemeIconBadge theme={d.theme} />
                  <ViewLink view={d.theme}>
                    <span title={d.label}>{d.label}</span>
                  </ViewLink>
                  {d.id === "instructions" && (
                    <span className="aa-baseline-tag">Baseline</span>
                  )}
                </span>
              </HoverTip>
              <span className="aa-driver-desc">{d.meaning}</span>
            </div>
            <span className="comet-col-state">
              <CostTrendBadge trend={d.trend} />
            </span>
            <div className="aa-conc-cell">
              <div className="aa-scale-track">
                <i className="aa-scale-tick" style={{ left: "25%" }} />
                <i className="aa-scale-tick" style={{ left: "50%" }} />
                <i className="aa-scale-tick" style={{ left: "75%" }} />
                <span
                  className="aa-scale-bar"
                  style={{
                    width: `${Math.max(1.5, d.sharePct)}%`,
                    background: THEME_BAR_COLOR[d.theme],
                  }}
                />
              </div>
              <div className="aa-driver-bar-meta">
                <span className="aa-drag-sub">
                  {fmtPct(d.sharePct)}
                  {d.priorSharePct !== null
                    ? ` (prior ${fmtPct(d.priorSharePct)})`
                    : " of token volume"}
                </span>
                {d.multiplier && (
                  <HoverTip
                    align="right"
                    tip={`Tasks with ${d.label.toLowerCase()} average ${d.multiplier.toFixed(1)}× the tokens of tasks without it.`}
                  >
                    <span className="aa-lift-tag" tabIndex={0}>
                      {d.multiplier.toFixed(1)}× vs clean
                    </span>
                  </HoverTip>
                )}
              </div>
            </div>
            <div className="aa-drag-val-stack">
              <span className="aa-drag-val">
                {d.tokens > 0
                  ? fmtTokens(d.tokens)
                  : fmtDuration(d.durationSeconds ?? 0)}
              </span>
              <span className="aa-drag-sub">
                {d.id === "verification" || d.tasks <= 0
                  ? d.detailText
                  : `${fmtCount(d.tasks)} tasks`}
              </span>
            </div>
            <div className="aa-drag-label">
              {d.topBucket ? (
                <>
                  <ViewLink
                    view={d.theme}
                    filterPatch={{ project_bucket: d.topBucket }}
                  >
                    {d.topBucket}
                  </ViewLink>
                  {d.topDetail && (
                    <span className="aa-drag-sub">{d.topDetail}</span>
                  )}
                </>
              ) : (
                <span className="pocket-empty">—</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

type DragItem = {
  bucket: string;
  tasks: number;
  durationSec: number;
  secPerTask: number;
  priorSecPerTask: number | null;
  recoverySec: number;
  bursts: number;
  pingPong: number;
  rereads: number;
  timeSharePct: number;
  trend: CostTrend;
};

type WallTimeSlice = {
  key: string;
  label: string;
  pct: number;
  sec: number;
  tasks: number;
  color: string;
};

function buildWallTimeSlices(
  items: readonly DragItem[],
  totalSec: number,
): { slices: WallTimeSlice[]; colorByBucket: Map<string, string> } {
  const byTime = items.toSorted((a, b) => b.durationSec - a.durationSec);
  const top = byTime.slice(0, 7);
  const colorByBucket = new Map<string, string>();
  const slices: WallTimeSlice[] = top.map((item, idx) => {
    const color = FALLBACK_SLICE_COLORS[idx % FALLBACK_SLICE_COLORS.length]!;
    colorByBucket.set(item.bucket, color);
    return {
      key: item.bucket,
      label: item.bucket,
      pct: totalSec > 0 ? (item.durationSec / totalSec) * 100 : 0,
      sec: item.durationSec,
      tasks: item.tasks,
      color,
    };
  });
  const rest = byTime.slice(7);
  const restSec = rest.reduce((s, i) => s + i.durationSec, 0);
  const restTasks = rest.reduce((s, i) => s + i.tasks, 0);
  if (restSec > 0 && rest.length > 0) {
    slices.push({
      key: "__other__",
      label: `Other ${fmtCount(rest.length)} projects`,
      pct: totalSec > 0 ? (restSec / totalSec) * 100 : 0,
      sec: restSec,
      tasks: restTasks,
      color: "var(--color-axis)",
    });
  }
  return { slices, colorByBucket };
}

function WallTimeDonutSvg({
  slices,
  totalSec,
  totalTasks,
  activeKey,
  onHover,
}: {
  slices: readonly WallTimeSlice[];
  totalSec: number;
  totalTasks: number;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active ? fmtDuration(active.sec) : fmtDuration(totalSec);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.pct, 0)}`
    : `${fmtCount(totalTasks)} tasks`;
  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Portfolio wall time breakdown by project (${centerTop})`}
      >
        <circle
          cx={106}
          cy={106}
          r={radius}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={stroke}
        />
        {slices.map((s) => {
          const frac = s.pct / 100;
          const dash = Math.max(1.5, frac * circ - 1.4);
          const dashOffset = -offset;
          offset += frac * circ;
          const dimmed = activeKey !== null && activeKey !== s.key;
          return (
            <circle
              key={s.key}
              cx={106}
              cy={106}
              r={radius}
              fill="none"
              stroke={s.color}
              strokeWidth={activeKey === s.key ? stroke + 4 : stroke}
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 106 106)"
              opacity={dimmed ? 0.28 : 1}
              className="aa-donut-slice"
              onMouseEnter={() => onHover(s.key)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="aa-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span>{centerSub}</span>
      </div>
    </div>
  );
}

function TimeDragRow({
  item,
  maxSecPerTask,
  color,
  active,
  onHover,
}: {
  item: DragItem;
  maxSecPerTask: number;
  color: string;
  active: boolean;
  onHover: (key: string | null) => void;
}) {
  const widthPct = Math.max(2, (item.secPerTask / maxSecPerTask) * 100);
  const recShare =
    item.durationSec > 0
      ? Math.min(100, (item.recoverySec / item.durationSec) * 100)
      : 0;
  const sliceKey = color === "var(--color-axis)" ? "__other__" : item.bucket;
  return (
    <div
      className={
        active ? "aa-drag-row aa-time-row active" : "aa-drag-row aa-time-row"
      }
      role="listitem"
      onMouseEnter={() => onHover(sliceKey)}
      onMouseLeave={() => onHover(null)}
    >
      <div className="aa-drag-label">
        <span className="theme-label-inline">
          <span
            className="theme-icon-badge"
            style={{ background: color }}
            aria-hidden="true"
          />
          <ViewLink
            view="tools"
            filterPatch={{ project_bucket: item.bucket }}
            ariaLabel={`Open Tools for ${item.bucket}`}
          >
            {item.bucket}
          </ViewLink>
        </span>
        <span className="aa-drag-sub">
          {fmtDuration(item.secPerTask)}/task
          {item.priorSecPerTask && item.priorSecPerTask > 0
            ? ` (prior ${fmtDuration(item.priorSecPerTask)})`
            : ""}{" "}
          · {fmtPct(item.timeSharePct, 0)} share
        </span>
      </div>
      <span className="comet-col-state">
        <CostTrendBadge trend={item.trend} />
      </span>
      <HoverTip
        align="left"
        tip={
          <>
            <strong>{item.bucket}</strong> · {fmtDuration(item.secPerTask)}/task
            ({fmtDuration(item.durationSec)} total,{" "}
            {fmtPct(item.timeSharePct, 1)} of portfolio across{" "}
            {fmtCount(item.tasks)} tasks)
            <div>
              Recovery: {fmtDuration(item.recoverySec)} ·{" "}
              {fmtCount(item.bursts)} bursts · {fmtCount(item.pingPong)}{" "}
              ping-pong · {fmtCount(item.rereads)} rereads
            </div>
          </>
        }
      >
        <div className="aa-stack-track" tabIndex={0}>
          <div className="aa-stack-fill" style={{ width: `${widthPct}%` }}>
            {recShare > 0 && (
              <span
                className="aa-stack-seg seg-recovery"
                style={{ width: `${recShare}%` }}
              />
            )}
            <span className="aa-stack-seg seg-primary seg-fill-rest" />
          </div>
        </div>
      </HoverTip>
      <span className="aa-drag-val">{fmtDuration(item.recoverySec)}</span>
      <span className="aa-drag-val aa-drag-muted">
        {fmtCount(item.bursts)} / {fmtCount(item.pingPong)}
      </span>
    </div>
  );
}

function toDragItem(row: Row, totalSec: number): DragItem {
  const durationSec = num(row["duration_seconds"]);
  const secPerTask = num(row["seconds_per_task"]);
  const priorSecRaw = row["prior_seconds_per_task"];
  const priorSecPerTask =
    priorSecRaw !== null && priorSecRaw !== undefined ? num(priorSecRaw) : null;
  const tasks = num(row["tasks"]);
  const priorTasks = num(row["prior_tasks"]);
  return {
    bucket: String(row["project_bucket"] ?? ""),
    tasks,
    durationSec,
    secPerTask,
    priorSecPerTask,
    recoverySec: num(row["failure_recovery_seconds"]),
    bursts: num(row["error_burst_tasks"]),
    pingPong: num(row["edit_ping_pong_tasks"]),
    rereads: num(row["duplicate_rereads"]),
    timeSharePct: totalSec > 0 ? (durationSec / totalSec) * 100 : 0,
    trend: classifyTimeTrend({
      recentSec: secPerTask,
      priorSec: priorSecPerTask,
      recentTasks: tasks,
      priorTasks,
    }),
  };
}

function TimeBottlenecksView({
  rows,
  portfolioSec,
  portfolioTasks,
  portfolioRecSec,
}: {
  rows: Row[];
  portfolioSec: number;
  portfolioTasks: number;
  portfolioRecSec: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const rowTotalSec = rows.reduce((s, r) => s + num(r["duration_seconds"]), 0);
  const totalSec = portfolioSec > 0 ? portfolioSec : rowTotalSec;
  const allItems: DragItem[] = rows
    .map((row) => toDragItem(row, totalSec))
    .filter((i) => i.bucket !== "" && (i.durationSec > 0 || i.recoverySec > 0))
    .toSorted(
      (a, b) => b.recoverySec - a.recoverySec || b.durationSec - a.durationSec,
    );
  const items = showAll ? allItems : allItems.slice(0, 12);
  if (items.length === 0) {
    return <p className="empty">No duration or recovery rows in scope.</p>;
  }
  const totalTasks =
    portfolioTasks > 0
      ? portfolioTasks
      : allItems.reduce((s, i) => s + i.tasks, 0);
  const totalRec =
    portfolioRecSec > 0
      ? portfolioRecSec
      : allItems.reduce((s, i) => s + i.recoverySec, 0);
  const maxSecPerTask = Math.max(...items.map((i) => i.secPerTask), 1);
  const { slices, colorByBucket } = buildWallTimeSlices(allItems, totalSec);

  return (
    <div className="aa-drag-block">
      <div className="aa-work-toolbar">
        <span className="aa-drag-sub">
          100% of portfolio wall time ({fmtDuration(totalSec)} ·{" "}
          {fmtDuration(totalRec)} failure recovery drag)
        </span>
        <div className="aa-dot-legend">
          <span>
            <i className="seg-primary" /> Wall time / task
          </span>
          <span>
            <i className="seg-recovery" /> Failure recovery share
          </span>
        </div>
      </div>
      <div className="aa-work-layout">
        <WallTimeDonutSvg
          slices={slices}
          totalSec={totalSec}
          totalTasks={totalTasks}
          activeKey={activeKey}
          onHover={setActiveKey}
        />
        <div className="aa-drag-table" role="list">
          <div className="aa-drag-head aa-time-head">
            <span>Project</span>
            <span>
              <HoverTip align="left" underline tip={COST_TREND_TIP}>
                <span tabIndex={0}>Trend</span>
              </HoverTip>
            </span>
            <span>Time / task (0–{fmtDuration(maxSecPerTask)})</span>
            <span className="num">Recovery</span>
            <span className="num">
              <HoverTip
                align="right"
                underline
                tip="Tasks with 3+ consecutive tool errors (bursts) / repeated edits to the same file (edit ping-pong loops)."
              >
                <span tabIndex={0}>Bursts / loops</span>
              </HoverTip>
            </span>
          </div>
          {items.map((item) => {
            const color = colorByBucket.get(item.bucket) ?? "var(--color-axis)";
            const sliceKey =
              color === "var(--color-axis)" ? "__other__" : item.bucket;
            return (
              <TimeDragRow
                key={item.bucket}
                item={item}
                maxSecPerTask={maxSecPerTask}
                color={color}
                active={activeKey === sliceKey}
                onHover={setActiveKey}
              />
            );
          })}
        </div>
      </div>
      {allItems.length > 12 && (
        <div className="aa-drag-foot">
          <span className="aa-drag-sub">
            Showing{" "}
            {showAll
              ? `all ${fmtCount(allItems.length)}`
              : `top ${fmtCount(items.length)} of ${fmtCount(allItems.length)}`}{" "}
            projects
          </span>
          <button
            type="button"
            className="panel-action-btn"
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll ? "Show top 12" : `Show all ${fmtCount(allItems.length)}`}
          </button>
        </div>
      )}
    </div>
  );
}

const COST_FOCUS_ORDER: readonly CostFocus[] = ["work", "drag", "drivers"];

const COST_FOCUS_SOURCE: Record<CostFocus, string> = {
  work: "cost_by_work_type",
  drag: "cost_drag",
  drivers: "cost_drivers",
};

function CostSubPanelBody({
  focus,
  workRows,
  driverRows,
  projectRows,
  summary,
}: {
  focus: CostFocus;
  workRows: Row[];
  driverRows: Row[];
  projectRows: Row[];
  summary: ReturnType<typeof summarizePortfolioCost>;
}) {
  const view = useView();
  const source = COST_FOCUS_SOURCE[focus];
  const failed = failedSources(view.errors, source);
  const unavailable = unavailableDataset(view, source);
  if (failed.length > 0) return <PanelError messages={failed} />;
  if (unavailable) {
    return <UnavailableCoverageNotice unavailable={unavailable} />;
  }
  if (focus === "work") {
    return (
      <>
        <SnapshotHorizonNote
          dataset="cost_by_work_type"
          subject="Token volume by work type"
        />
        <WorkTypeSpendView rows={workRows} />
      </>
    );
  }
  if (focus === "drag") {
    return (
      <TimeBottlenecksView
        rows={projectRows}
        portfolioSec={summary.totalSec}
        portfolioTasks={summary.totalTasks}
        portfolioRecSec={summary.recSec}
      />
    );
  }
  return (
    <>
      <SnapshotHorizonNote
        dataset="cost_drivers"
        subject="Theme cost drivers"
      />
      <CostWholeSummary driverRows={driverRows} projectRows={projectRows} />
      <ThemeDriversView driverRows={driverRows} projectRows={projectRows} />
    </>
  );
}

export function OverviewCostDragSection({
  workRows,
  driverRows,
  projectRows,
  initialFocus = "work",
}: {
  workRows: Row[];
  driverRows: Row[];
  projectRows: Row[];
  initialFocus?: CostFocus;
}) {
  const [focus, setFocus] = useState<CostFocus>(initialFocus);
  const subTabs: Array<{ id: CostFocus; label: string }> = [
    { id: "work", label: "Token volume by work type" },
    { id: "drag", label: "Time & rework drag" },
    { id: "drivers", label: "Theme cost drivers" },
  ];
  const moveTo = (next: CostFocus) => {
    setFocus(next);
    if (typeof document !== "undefined") {
      document.getElementById(`cost-subtab-${next}`)?.focus();
    }
  };
  const onSubtabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = COST_FOCUS_ORDER.indexOf(focus);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveTo(COST_FOCUS_ORDER[(idx + 1) % COST_FOCUS_ORDER.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveTo(
        COST_FOCUS_ORDER[
          (idx - 1 + COST_FOCUS_ORDER.length) % COST_FOCUS_ORDER.length
        ]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveTo("work");
    } else if (event.key === "End") {
      event.preventDefault();
      moveTo("drivers");
    }
  };
  const summary = summarizePortfolioCost(driverRows, projectRows);
  return (
    <Section zone="summary" dataQ="Q2" hideContributors>
      <Panel
        title="Cost & drag"
        titleTip="Where total token volume and wall time go, and which analysis themes inflate cost most. Lower drag is better."
        signals={["overview.theme_trends"]}
        span={12}
        zone="summary"
        dataQ="Q2"
        hideContributors
        chartGuide={COST_GUIDE}
        infoExtra={COST_DATA_NOTE}
      >
        <div
          className="coverage-caveat-strip"
          role="note"
          aria-label="Why USD is omitted"
        >
          <span className="coverage-caveat-label">Why tokens, not USD</span>
          <span>
            Raw token totals mix cached input (~97%), uncached input/output, and
            subscription plans (Max/Pro/Enterprise), so dollar estimates would
            mislead. Run <code>diagnose session</code> in the CLI for
            per-session USD estimates.
          </span>
        </div>
        <div
          className="aa-subtabs"
          role="tablist"
          aria-label="Cost and drag focus"
          onKeyDown={onSubtabKeyDown}
        >
          {subTabs.map((tab) => {
            const active = focus === tab.id;
            return (
              <button
                key={tab.id}
                id={`cost-subtab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`cost-subpanel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                data-label={tab.label}
                className={active ? "aa-subtab active" : "aa-subtab"}
                onClick={() => setFocus(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div
          id={`cost-subpanel-${focus}`}
          role="tabpanel"
          aria-labelledby={`cost-subtab-${focus}`}
        >
          <CostSubPanelBody
            focus={focus}
            workRows={workRows}
            driverRows={driverRows}
            projectRows={projectRows}
            summary={summary}
          />
        </div>
      </Panel>
    </Section>
  );
}
