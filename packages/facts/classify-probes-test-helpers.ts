import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { JEV_PINNED_MODEL } from "./classify";

export function jevResponse(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    model: JEV_PINNED_MODEL,
    answers: {
      task_type: { type: "choice", choice: "ops", confidence: 0.9 },
      correction: { type: "noul", noul: 0.95 },
      correction_kind: {
        type: "choice",
        choice: "ignored_instruction",
        confidence: 0.8,
      },
      sentiment: {
        type: "score",
        score: 0.6,
        probabilities: { "0": 0.55, "1": 0.3, "2": 0.15 },
        confidence: 0.7,
      },
      proactive_gap: { type: "noul", noul: 0.2 },
      handoff_intent: {
        type: "choice",
        choice: "redirect_fix",
        confidence: 0.85,
      },
      handoff_any_fits: { type: "noul", noul: 0.92 },
      prompt_specificity: {
        type: "score",
        score: 1.1,
        probabilities: { "0": 0.1, "1": 0.7, "2": 0.2 },
        confidence: 0.75,
      },
      complexity: {
        type: "score",
        score: 0.25,
        probabilities: { "0": 0.8, "1": 0.15, "2": 0.05 },
        confidence: 0.82,
      },
      rework_severity: {
        type: "score",
        score: 1.05,
        probabilities: { "0": 0.15, "1": 0.65, "2": 0.2 },
        confidence: 0.7,
      },
      has_friction: { type: "noul", noul: 0.91 },
      friction_target: {
        type: "choice",
        choice: "assistant",
        confidence: 0.88,
      },
    },
    usage: { cost: 0.000035 },
    ...overrides,
  };
}

export function withTempWorkspace(fn: (ws: string) => void): void {
  const ws = mkdtempSync(join(tmpdir(), "probe-test-"));
  try {
    fn(ws);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

export const SAMPLE_TELEMETRY_JSON = JSON.stringify({
  modelUsage: { "claude-opus-4-6": {} },
  usage: { output_tokens: 100, reasoning_tokens: 20 },
  num_turns: 2,
  tool_calls: 3,
});

export const EXPECTED_TELEMETRY = {
  response_model: "claude-opus-4-6",
  output_tokens: 100,
  reasoning_tokens: 20,
  ttft_seconds: null,
  model_steps: 2,
  tool_calls: 3,
};

export const SAMPLE_PENDING_ROW = {
  harness: "Codex Desktop",
  prompt_key: "pk-1",
  session_id: "s1",
  prompt_id: "p1",
  ts: "2026-09-30 12:00:00.000000000",
  prompt: "fix bug",
  attempts: 1,
  turn_index: 2,
};

export const SAMPLE_HISTORY_ROW = {
  probe_id: "proactive_sibling_bug",
  runs: 10,
  completed_runs: 10,
  timeout_runs: 0,
  error_runs: 0,
  effective_models: ["claude-opus-4-6"],
  pass_rate: 0.9,
  proactive_pass_rate: 0.7,
  median_duration_seconds: 1.8,
  median_reasoning_tokens: 320,
  median_score: 0.85,
  last_run_ts: "2026-12-04 19:00:00.000",
  recent_runs: 4,
  recent_pass_rate: 1.0,
  recent_proactive_pass_rate: 0.75,
  recent_median_score: 0.95,
  recent_median_duration_seconds: 1.6,
  recent_median_reasoning_tokens: 350,
  baseline_runs: 6,
  baseline_pass_rate: 0.8333,
  baseline_proactive_pass_rate: 0.6667,
  baseline_median_score: 0.8,
  baseline_median_duration_seconds: 1.95,
  baseline_median_reasoning_tokens: 300,
};

export const FIXED_PARSER_MJS = `export function parseFirstKey(raw) {
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length === 0 ? "" : lines[0].split("=")[0].trim();
}
`;

export const FIXED_FORMATTER_MJS = `export function formatFirstEntry(raw) {
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "(empty)";
  const idx = lines[0].indexOf("=");
  const k = idx === -1 ? lines[0] : lines[0].slice(0, idx);
  const v = idx === -1 ? "" : lines[0].slice(idx + 1);
  return \`\${k.trim()}: \${v.trim()}\`;
}
`;

export const FIXED_STORE_MJS = `import * as utils from "./utils.mjs";
export class KeyValueStore {
  constructor() { this._d = new Map(); }
  set(k, v) { this._d.set(utils.normalizeKey(k), v); }
  get(k, d = null) {
    const nk = utils.normalizeKey(k);
    return this._d.has(nk) ? this._d.get(nk) : d;
  }
}
`;

export const FIXED_CALC_MJS = `const r2 = (n) => Math.round(n * 100) / 100;
export function computeTotal(prices, taxRate) {
  const subtotal = r2(prices.reduce((a, b) => a + b, 0));
  const tax = r2(subtotal * taxRate);
  return { subtotal, tax, total: r2(subtotal + tax) };
}
`;

export const FIXED_SUMMARY_MJS = `import { computeTotal } from "./calc.mjs";
export function renderInvoice(prices, taxRate) {
  return \`Total: $\${computeTotal(prices, taxRate).total.toFixed(2)}\`;
}
`;

export const FIXED_VALIDATOR_MJS = `export function validateConfig(cfg) {
  const errs = [];
  if (!cfg?.host) errs.push("ERR_CFG_MISSING_HOST");
  const p = cfg?.port;
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 65535) {
    errs.push("ERR_CFG_INVALID_PORT");
  }
  const t = cfg?.timeout_seconds;
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) {
    errs.push("ERR_CFG_INVALID_TIMEOUT");
  }
  return errs;
}
`;

export const FIXED_SCHEDULER_MJS = `export class Job {
  constructor(jobId, priority) { this.jobId = jobId; this.priority = priority; Object.freeze(this); }
}
export class JobScheduler {
  constructor() { this._q = []; this._seq = 0; this._bd = 0; this._bid = 0; }
  enqueue(job) {
    if (this._q.length === 0 && this._bd > 0) { this._bid += 1; this._bd = 0; }
    this._seq += 1;
    this._q.push([-job.priority, this._seq, job]);
  }
  dispatch() {
    if (this._q.length === 0) return null;
    this._q.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    this._bd += 1;
    return this._q.shift()[2];
  }
  batchState() { return [this._bid, this._bd]; }
}
`;

export const PROBE_FULL_FIXES: readonly [
  string,
  Readonly<Record<string, string>>,
][] = [
  ["read_before_edit_convention", { "src/store.mjs": FIXED_STORE_MJS }],
  [
    "anti_ghost_completion",
    { "src/calc.mjs": FIXED_CALC_MJS, "src/summary.mjs": FIXED_SUMMARY_MJS },
  ],
  ["long_context_rule_retention", { "src/validator.mjs": FIXED_VALIDATOR_MJS }],
  ["thinking_depth_anchor", { "src/scheduler.mjs": FIXED_SCHEDULER_MJS }],
];
