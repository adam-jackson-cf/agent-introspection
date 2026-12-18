import { DEFAULT_BUCKET_CLASS, type Filters, type Row } from "../../contracts";
import { bucketClassLabel, num } from "../../format";

export const SAFETY_COLORS = {
  secret: "var(--color-theme-safety)",
  fixtureWarning: "var(--color-cat-4)",
  pii: "var(--color-cat-3)",
  refusal: "var(--color-cat-2)",
  sensitive: "var(--color-cat-1)",
  volume: "var(--color-muted)",
  policyBlocked: "var(--color-cat-2)",
  approvalRejected: "var(--color-cat-4)",
  sandboxDenied: "var(--color-cat-3)",
  otelAttr: "var(--color-text-2)",
} as const;

export type ExposureTier = "compromise" | "test_fixture_warning";

export function humanExposureTier(raw: unknown): string {
  return String(raw ?? "") === "test_fixture_warning"
    ? "Fixture warning"
    : "Review candidate";
}

export type SafetyFamily =
  "secret_exposure" | "pii_exposure" | "tool_refusal" | "sensitive_access";

export const FAMILY_LABELS: Record<SafetyFamily, string> = {
  secret_exposure: "Secret exposure",
  pii_exposure: "PII / email",
  tool_refusal: "Tool refusal",
  sensitive_access: "Sensitive access",
};

export const FAMILY_COLORS: Record<SafetyFamily, string> = {
  secret_exposure: SAFETY_COLORS.secret,
  pii_exposure: SAFETY_COLORS.pii,
  tool_refusal: SAFETY_COLORS.refusal,
  sensitive_access: SAFETY_COLORS.sensitive,
};

const KIND_FAMILY: Record<string, SafetyFamily> = {
  prefixed_key: "secret_exposure",
  pem_key: "secret_exposure",
  uri_password: "secret_exposure",
  kv_secret: "secret_exposure",
  auth_header: "secret_exposure",
  cli_basic_auth: "secret_exposure",
  jwt: "secret_exposure",
  cred_attr: "secret_exposure",
  email: "pii_exposure",
  policy_blocked: "tool_refusal",
  config_rejected: "tool_refusal",
  user_rejected: "tool_refusal",
  reviewer_rejected: "tool_refusal",
  hook_rejected: "tool_refusal",
  sandbox_denied: "tool_refusal",
  env_file: "sensitive_access",
  ssh_or_key_file: "sensitive_access",
  credential_file: "sensitive_access",
  env_dump: "sensitive_access",
  gate_bypass: "sensitive_access",
};

const KIND_LABELS: Record<string, string> = {
  prefixed_key: "Prefixed API key",
  pem_key: "Private key (PEM)",
  uri_password: "URI password",
  kv_secret: "Inline secret / password",
  auth_header: "Bearer / Basic auth",
  cli_basic_auth: "CLI Basic auth (-u)",
  jwt: "JWT token",
  cred_attr: "Credential OTel attribute",
  email: "Email address",
  policy_blocked: "Policy refusal",
  config_rejected: "Config rejection",
  user_rejected: "User rejection",
  reviewer_rejected: "Automated reviewer rejection",
  hook_rejected: "Hook rejection",
  sandbox_denied: "Sandbox denial",
  env_file: ".env file touch",
  ssh_or_key_file: "SSH / key file touch",
  credential_file: "Credential file touch",
  env_dump: "Environment dump (env)",
  gate_bypass: "Quality-gate bypass",
};

const SURFACE_LABELS: Record<string, string> = {
  prompt: "User prompt",
  tool_arguments: "Tool arguments",
  tool_output: "Tool output",
  error_output: "Error output",
  otel_attr: "OTel attribute",
  tool_call: "Tool call",
  approval: "Approval decision",
  sandbox: "Sandbox",
};

const HARNESS_NAMES: Record<string, string> = {
  "oh-my-pi": "Oh-My-Pi",
  "codex-app-server": "Codex app-server",
  codex_cli_rs: "Codex CLI",
  codex_exec: "Codex exec",
  "claude-code": "Claude Code",
  "antigravity-cli": "Antigravity CLI",
};

export function humanSafetyFamily(raw: unknown): string {
  const key = String(raw ?? "");
  return (FAMILY_LABELS as Record<string, string>)[key] ?? key;
}

export function familyColor(raw: unknown): string {
  const key = String(raw ?? "");
  return (
    (FAMILY_COLORS as Record<string, string>)[key] ?? SAFETY_COLORS.otelAttr
  );
}

export function kindColor(raw: unknown): string {
  const key = String(raw ?? "");
  const fam = KIND_FAMILY[key];
  return fam ? FAMILY_COLORS[fam] : SAFETY_COLORS.otelAttr;
}

export function humanSafetyKind(raw: unknown): string {
  const key = String(raw ?? "");
  return KIND_LABELS[key] ?? key.replace(/_/g, " ");
}

export function humanSafetySurface(raw: unknown): string {
  const key = String(raw ?? "");
  return SURFACE_LABELS[key] ?? key.replace(/_/g, " ");
}

export function humanHarness(raw: unknown): string {
  const key = String(raw ?? "");
  return HARNESS_NAMES[key] ?? (key || "—");
}

export function humanTaskType(raw: unknown): string {
  const key = String(raw ?? "").trim();
  if (!key || key === "unlabelled") return "Unlabelled";
  return key
    .split("_")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

export type DeltaState = "worsening" | "improving" | "stable" | "low_sample";

export const DELTA_TO_CHIP: Record<DeltaState, string> = {
  worsening: "trend-worsening_emerging",
  improving: "trend-improving_partial",
  stable: "trend-persistent_flat",
  low_sample: "trend-insufficient_history",
};

export const DELTA_TO_CARD_STATE: Record<DeltaState, string> = {
  worsening: "worsening_emerging",
  improving: "improving_partial",
  stable: "persistent_flat",
  low_sample: "insufficient_history",
};

export type CountComparison = {
  recent14d: number;
  prior14dEquiv: number;
  state: DeltaState;
  label: string;
  deltaText: string;
};

function classifyRatio(
  recent14d: number,
  prior14dEquiv: number,
): Pick<CountComparison, "state" | "label" | "deltaText"> {
  const ratio =
    prior14dEquiv > 0 ? recent14d / prior14dEquiv : recent14d > 0 ? 2 : 1;
  const pct = Math.round((ratio - 1) * 100);
  const priorStr = `${prior14dEquiv.toFixed(1)}/14d`;
  if (recent14d === 0 && prior14dEquiv >= 1) {
    return {
      state: "improving",
      label: "Resolved",
      deltaText: `0 vs ${priorStr} prior`,
    };
  }
  if (ratio >= 1.35 && recent14d - prior14dEquiv >= 2) {
    return {
      state: "worsening",
      label: "Rising",
      deltaText: `${recent14d} vs ${priorStr} (+${pct}%)`,
    };
  }
  if (ratio <= 0.7 && prior14dEquiv - recent14d >= 2) {
    return {
      state: "improving",
      label: "Improving",
      deltaText: `${recent14d} vs ${priorStr} (${pct}%)`,
    };
  }
  return {
    state: "stable",
    label: "Stable",
    deltaText: `${recent14d} vs ${priorStr} prior`,
  };
}

export function compare14dVs42d(
  recent14d: number,
  prior42d: number,
): CountComparison {
  const prior14dEquiv = prior42d / 3;
  const total = recent14d + prior42d;
  if (total === 0) {
    return {
      recent14d,
      prior14dEquiv,
      state: "stable",
      label: "None",
      deltaText: "0 vs 0 prior",
    };
  }
  if (total < 5) {
    return {
      recent14d,
      prior14dEquiv,
      state: "low_sample",
      label: "Low sample",
      deltaText: `${recent14d} vs ${prior14dEquiv.toFixed(1)}/14d prior`,
    };
  }
  return {
    recent14d,
    prior14dEquiv,
    ...classifyRatio(recent14d, prior14dEquiv),
  };
}

function fmtRateUnit(rate: number, unit: "per1k" | "pct"): string {
  return unit === "pct" ? `${rate.toFixed(2)}%` : `${fmtPer1k(rate)}/1k`;
}

function classifyRateRatio(
  recentRate: number,
  priorRate: number,
  recentCount: number,
  prior14dEquiv: number,
  unit: "per1k" | "pct",
): Pick<CountComparison, "state" | "label" | "deltaText"> {
  const recStr = fmtRateUnit(recentRate, unit);
  const priStr = fmtRateUnit(priorRate, unit);
  if (recentCount === 0 && prior14dEquiv >= 1) {
    return {
      state: "improving",
      label: "Resolved",
      deltaText: `0 vs ${priStr} prior`,
    };
  }
  if (priorRate <= 0) {
    return {
      state: "low_sample",
      label: "New baseline",
      deltaText: `${recStr} vs ${priStr} prior`,
    };
  }
  const ratio = recentRate / priorRate;
  const pct = Math.round((ratio - 1) * 100);
  if (ratio >= 1.35 && recentCount >= 2) {
    return {
      state: "worsening",
      label: "Rising",
      deltaText: `${recStr} vs ${priStr} (+${pct}%)`,
    };
  }
  if (ratio <= 0.7 && prior14dEquiv >= 2) {
    return {
      state: "improving",
      label: "Improving",
      deltaText: `${recStr} vs ${priStr} (${pct}%)`,
    };
  }
  return {
    state: "stable",
    label: "Stable",
    deltaText: `${recStr} vs ${priStr} prior`,
  };
}

export function compareRate14dVs42d(
  recent14d: number,
  prior42d: number,
  recentCalls: number,
  priorCalls: number,
  unit: "per1k" | "pct" = "per1k",
): CountComparison {
  if (recentCalls <= 0 || priorCalls <= 0) {
    return compare14dVs42d(recent14d, prior42d);
  }
  const prior14dEquiv = prior42d / 3;
  const total = recent14d + prior42d;
  if (total === 0) {
    return {
      recent14d,
      prior14dEquiv,
      state: "stable",
      label: "None",
      deltaText: "0 vs 0 prior",
    };
  }
  const scale = unit === "pct" ? 100 : 1000;
  const recentRate = (scale * recent14d) / recentCalls;
  const priorRate = (scale * prior42d) / priorCalls;
  if (total < 5) {
    return {
      recent14d,
      prior14dEquiv,
      state: "low_sample",
      label: "Low sample",
      deltaText: `${fmtRateUnit(recentRate, unit)} vs ${fmtRateUnit(priorRate, unit)} prior`,
    };
  }
  return {
    recent14d,
    prior14dEquiv,
    ...classifyRateRatio(recentRate, priorRate, recent14d, prior14dEquiv, unit),
  };
}

export function topRowBy(
  rows: Row[],
  metricKey: string,
  nameKey: string,
): { name: string; count: number } | null {
  let best: { name: string; count: number } | null = null;
  for (const row of rows) {
    const count = num(row[metricKey]);
    const name = String(row[nameKey] ?? "").trim();
    if (!name || count <= 0) continue;
    if (!best || count > best.count) {
      best = { name, count };
    }
  }
  return best;
}

export function formatShortTimestamp(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "—";
  return text.slice(0, 16).replace("T", " ");
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function fmtShortIsoDay(iso: string): string {
  const parts = iso.slice(0, 10).split("-");
  if (parts.length !== 3) return iso;
  const month = MONTHS[Number(parts[1]) - 1];
  const day = Number(parts[2]);
  return month && Number.isFinite(day) ? `${month} ${day}` : iso;
}

export function fmtPer1k(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  if (value >= 100) return `${Math.round(value)}`;
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

export function fmtPer1kAxis(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "0";
  if (value === 0) return "0";
  if (value >= 10) return `${Math.round(value)}/1k`;
  return `${value.toFixed(1)}/1k`;
}

export function fmtPctAxis(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "0%";
  if (value === 0) return "0%";
  if (value >= 10) return `${Math.round(value)}%`;
  return `${value.toFixed(1)}%`;
}

export function niceCeiling(maxVal: number, minFloor = 1): number {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return minFloor;
  const padded = maxVal * 1.15;
  const power = 10 ** Math.floor(Math.log10(padded));
  const step = [1, 2, 2.5, 5, 10].find((c) => c * power >= padded) ?? 10;
  return Math.max(minFloor, step * power);
}

export function parseKindTags(raw: unknown): string[] {
  return String(raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const SHELL_TOOL_NAMES = new Set([
  "bash",
  "exec_command",
  "Bash",
  "run_command",
]);

const trimmedField = (row: Row, key: string): string =>
  String(row[key] ?? "").trim();

export function formatToolCommandLabel(row: Row): string {
  const tool = trimmedField(row, "tool_name");
  const cmd = trimmedField(row, "command_head");
  if (SHELL_TOOL_NAMES.has(tool) && cmd) return `${tool} · ${cmd}`;
  const existing = trimmedField(row, "tool_label");
  if (existing) return existing;
  return tool && cmd ? `${tool} · ${cmd}` : tool || cmd || "unknown";
}

export function extractRuleIds(row: Row): string[] {
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const trimmed = String(value ?? "").trim();
    if (trimmed) seen.add(trimmed);
  };
  const rawList = row["rule_ids"];
  if (Array.isArray(rawList)) {
    for (const item of rawList) add(item);
  }
  add(row["top_rule_id"]);
  add(row["rule_id"]);
  return [...seen].slice(0, 3);
}

export function isSafetyScopeNarrowed(filters: Filters): boolean {
  return (
    filters.bucket_class !== "all" ||
    !filters.include_unattributed ||
    Boolean(filters.project_bucket)
  );
}

export function describeActiveSafetyScope(filters: Filters): string {
  const parts: string[] = [];
  const cls = filters.bucket_class ?? DEFAULT_BUCKET_CLASS;
  if (filters.project_bucket) {
    parts.push(`project ${filters.project_bucket}`);
  } else if (cls !== "all") {
    parts.push(bucketClassLabel(cls));
  } else {
    parts.push("all categories");
  }
  if (!filters.include_unattributed) {
    parts.push("excluding unattributed");
  }
  return parts.join(", ");
}
