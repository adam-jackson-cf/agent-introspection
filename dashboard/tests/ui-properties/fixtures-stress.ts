import type { Row } from "../../src/contracts";

const LONG_BUCKET_NAMES = [
  "agent-introspection",
  "enaible-analyzers",
  "oh-my-pi-config",
  "eval:agent-rails-sandboxes",
  "eval:enaible-sandboxes",
  "platform-telemetry-gateway",
  "quality-gate-verifier",
  "workspace-indexer-service",
] as const;

const LONG_MODEL_NAMES = [
  "gemini-4-hydrogen-tiered-high",
  "claude-haiku-4-5-20251001",
  "gpt-6.2-sol",
  "claude-fable-5-1",
  "gpt-6-sol",
  "claude-opus-5-5-high",
] as const;

function buildStressBuckets(existing: Row[]): Row[] {
  if (existing.length === 0) return existing;
  const template = existing[0]!;
  const extra: Row[] = [];
  for (let i = 0; i < 28; i += 1) {
    const baseName =
      i < LONG_BUCKET_NAMES.length
        ? LONG_BUCKET_NAMES[i]!
        : `stress-project-bucket-${String(i + 1).padStart(2, "0")}`;
    extra.push({
      ...template,
      project_bucket: baseName,
      bucket_class: i % 5 === 0 ? "config_tooling" : "code_repo",
      tasks: Math.max(5, 80 - i * 2),
      total_tokens: Math.max(250_000, 9_500_000 - i * 260_000),
      total_rows: 34,
    });
  }
  return [...existing.map((r) => ({ ...r, total_rows: 34 })), ...extra];
}

function buildStressProviderLatency(existing: Row[]): Row[] {
  if (existing.length === 0) return existing;
  const template = existing[0]!;
  return [
    ...existing,
    ...LONG_MODEL_NAMES.map((model, idx) => ({
      ...template,
      model,
      harness: idx % 2 === 0 ? "antigravity-cli" : "claude-code",
      calls: 420 - idx * 40,
      ttft_p50_seconds: 0.7 + idx * 0.12,
      ttft_p95_seconds: 1.8 + idx * 0.25,
      output_rate: idx === 0 ? 310 : 48 + idx * 9,
      output_rate_p50: idx === 0 ? 285 : 44 + idx * 8,
      enough_calls: 1,
      enough_ttft: 1,
      enough_tps: 1,
    })),
  ];
}

export function augmentStressDatasets(
  datasets: Record<string, Record<string, Row[]>>,
): Record<string, Record<string, Row[]>> {
  const cost = datasets["cost"];
  if (cost && Array.isArray(cost["by_bucket"])) {
    cost["by_bucket"] = buildStressBuckets(cost["by_bucket"]);
  }
  const models = datasets["models"];
  if (models && Array.isArray(models["provider_latency"])) {
    models["provider_latency"] = buildStressProviderLatency(
      models["provider_latency"],
    );
  }
  return datasets;
}

export function augmentStressSessionRows(
  rows: Row[],
  kind: "calls" | "signals" | "safety",
): Row[] {
  if (rows.length === 0 || rows.length >= 110) return rows;
  const template = rows[0]!;
  const extra: Row[] = [];
  for (let i = rows.length; i < 115; i += 1) {
    extra.push({
      ...template,
      call_id: `stress-${kind}-${i}`,
      event_id: `stress-${kind}-${i}`,
      ts: `2026-12-12 10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`,
    });
  }
  return [...rows, ...extra];
}

export function shouldInjectFault(sql: string): boolean {
  if (process.env["BOMBADIL_FAULT_INJECT"] !== "1") return false;
  return (
    sql.includes("AS mcp_connections") ||
    sql.includes("AS policy_denials") ||
    sql.includes("AS verify_depth")
  );
}
