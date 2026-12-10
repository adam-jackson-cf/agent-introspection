import type { Row } from "../contracts";
import { num } from "../format";

export const SAFETY_COLORS = {
  secret: "#b91c1c",
  pii: "#d97706",
  refusal: "#4f46e5",
  sensitive: "#0d9488",
  prompt: "#9f1239",
  toolIo: "#c2410c",
  otelAttr: "#516660",
} as const;

export type SafetyFamily =
  | "secret_exposure"
  | "pii_exposure"
  | "tool_refusal"
  | "sensitive_access";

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

export function parseKindTags(raw: unknown): string[] {
  return String(raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
