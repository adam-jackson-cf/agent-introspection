import { useState } from "react";
import type { Row } from "../../contracts";
import { fmtTokens, num, plural } from "../../format";
import type { SessionSummary } from "./model";

export function findTurnForTimestamp(
  tasks: readonly Row[],
  atRaw: unknown,
  fallback: number | null,
): number | null {
  const at = typeof atRaw === "string" ? atRaw.slice(0, 19) : "";
  if (!at) return fallback;
  for (let i = tasks.length - 1; i >= 0; i -= 1) {
    const raw = tasks[i]?.["started"];
    if (typeof raw === "string" && raw.length > 0 && raw.slice(0, 19) <= at) {
      return i;
    }
  }
  return fallback;
}

export function formatUsageFooterSummary(
  usage: readonly Row[],
  summary: SessionSummary,
): string {
  const subTok = usage.reduce((s, r) => s + num(r["subagent_tokens"]), 0);
  const subSess = usage.reduce((s, r) => s + num(r["subagent_sessions"]), 0);
  const base = summary.hasUsageRows
    ? `Full-session usage totals (${plural(summary.usageOperations, "event")})`
    : "Derived from retained per-turn token totals (no usage-event rows)";
  if (subTok > 0) {
    const rootTok = Math.max(0, summary.usageTotal - subTok);
    return `${base} · Includes ${plural(subSess || 1, "delegated subagent session")} (${fmtTokens(rootTok)} root + ${fmtTokens(subTok)} subagent)`;
  }
  return `${base} · Not filtered by turn`;
}

export function CopySessionCliButton({
  harness,
  session,
}: {
  harness: string;
  session: string;
}) {
  const [copied, setCopied] = useState(false);
  const cliCmd = `agent-introspection diagnose session --harness ${harness} --session ${session}`;
  const onCopy = () => {
    void navigator?.clipboard?.writeText(cliCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <button
      type="button"
      className="ses-clear-btn"
      onClick={onCopy}
      title={`Copy CLI handoff command: ${cliCmd}`}
    >
      {copied ? "Copied CLI" : "Copy CLI"}
    </button>
  );
}
