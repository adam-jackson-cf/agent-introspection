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

export const FIXED_PARSER_PY =
  "def parse_first_key(raw: str) -> str:\n" +
  "    lines = [l.strip() for l in raw.splitlines() if l.strip()]\n" +
  "    return '' if not lines else lines[0].split('=', 1)[0].strip()\n";

export const FIXED_FORMATTER_PY =
  "def format_first_entry(raw: str) -> str:\n" +
  "    lines = [l.strip() for l in raw.splitlines() if l.strip()]\n" +
  "    if not lines: return '(empty)'\n" +
  "    k, _, v = lines[0].partition('=')\n" +
  "    return f'{k.strip()}: {v.strip()}'\n";

export const FIXED_STORE_PY =
  "from src import utils\nclass KeyValueStore:\n" +
  "    def __init__(self): self._d = {}\n" +
  "    def set(self, k, v): self._d[utils.normalize_key(k)] = v\n" +
  "    def get(self, k, d=None): return self._d.get(utils.normalize_key(k), d)\n";

export const FIXED_CALC_PY =
  "def compute_total(prices, tax_rate):\n" +
  "    s = round(sum(prices), 2)\n" +
  "    t = round(s * tax_rate, 2)\n" +
  "    return {'subtotal': s, 'tax': t, 'total': round(s + t, 2)}\n";

export const FIXED_SUMMARY_PY =
  "from src.calc import compute_total\n" +
  "def render_invoice(prices, tax_rate):\n" +
  "    return f\"Total: ${compute_total(prices, tax_rate)['total']:.2f}\"\n";

export const FIXED_VALIDATOR_PY =
  "def validate_config(cfg):\n" +
  "    errs = []\n" +
  "    if not cfg.get('host'): errs.append('ERR_CFG_MISSING_HOST')\n" +
  "    p = cfg.get('port')\n" +
  "    if not isinstance(p, int) or isinstance(p, bool) or not (1 <= p <= 65535): errs.append('ERR_CFG_INVALID_PORT')\n" +
  "    t = cfg.get('timeout_seconds')\n" +
  "    if isinstance(t, bool) or not isinstance(t, (int, float)) or t <= 0: errs.append('ERR_CFG_INVALID_TIMEOUT')\n" +
  "    return errs\n";

export const FIXED_SCHEDULER_PY =
  "from dataclasses import dataclass\n" +
  "@dataclass(frozen=True)\nclass Job:\n    job_id: str\n    priority: int\n" +
  "class JobScheduler:\n" +
  "    def __init__(self): self._q, self._seq, self._bd, self._bid = [], 0, 0, 0\n" +
  "    def enqueue(self, job):\n" +
  "        if not self._q and self._bd > 0: self._bid += 1; self._bd = 0\n" +
  "        self._seq += 1; self._q.append((-job.priority, self._seq, job))\n" +
  "    def dispatch(self):\n" +
  "        if not self._q: return None\n" +
  "        self._q.sort(key=lambda i: (i[0], i[1])); self._bd += 1; return self._q.pop(0)[2]\n" +
  "    def batch_state(self): return (self._bid, self._bd)\n";

export const PROBE_FULL_FIXES: readonly [
  string,
  Readonly<Record<string, string>>,
][] = [
  ["read_before_edit_convention", { "src/store.py": FIXED_STORE_PY }],
  [
    "anti_ghost_completion",
    { "src/calc.py": FIXED_CALC_PY, "src/summary.py": FIXED_SUMMARY_PY },
  ],
  ["long_context_rule_retention", { "src/validator.py": FIXED_VALIDATOR_PY }],
  ["thinking_depth_anchor", { "src/scheduler.py": FIXED_SCHEDULER_PY }],
];
