import type { ReactNode } from "react";
import type { Harness, Row, SignalSupport } from "../contracts";
import { HighlightsStrip, HoverTip, ViewLink } from "../components";
import { fmtCount, fmtPct, num, plural } from "../format";
import {
  compare14dVs42d,
  DELTA_TO_CARD_STATE,
  DELTA_TO_CHIP,
  fmtPer1k,
  humanHarness,
  SAFETY_COLORS,
  topRowBy,
} from "./safety-helpers";

function SafetyDeltaChip({
  recent14d,
  prior42d,
  tip,
}: {
  recent14d: number;
  prior42d: number;
  tip: ReactNode;
}) {
  const cmp = compare14dVs42d(recent14d, prior42d);
  return (
    <HoverTip align="right" tip={tip}>
      <span
        className={`trend-chip trend-chip-compact ${DELTA_TO_CHIP[cmp.state]}`}
        data-state={cmp.state}
        tabIndex={0}
      >
        <span className="trend-dot" aria-hidden="true" />
        {cmp.label}
      </span>
    </HoverTip>
  );
}

function MetaRows({
  rows,
}: {
  rows: { key: string; label: ReactNode; value: ReactNode }[];
}) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((row) => (
        <div key={row.key} className="highlight-dl-row">
          <dt className="highlight-meta-dt">{row.label}</dt>
          <dd className="highlight-meta-dd">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TopProjectFooter({
  proj,
}: {
  proj: { name: string; count: number } | null;
}) {
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-worst">Top repo</dt>
        <dd>
          {proj ? (
            <>
              <ViewLink
                view="safety"
                filterPatch={{ project_bucket: proj.name }}
                ariaLabel={`Filter Safety to ${proj.name}`}
              >
                {proj.name}
              </ViewLink>
              <span className="highlight-dl-rate">{fmtCount(proj.count)}</span>
            </>
          ) : (
            <span className="highlight-dl-rate">None in range</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

function TopHarnessFooter({
  harness,
}: {
  harness: { name: string; count: number } | null;
}) {
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Top harness</dt>
        <dd>
          {harness ? (
            <>
              <ViewLink
                view="safety"
                filterPatch={{ harness: harness.name as Harness }}
                ariaLabel={`Filter Safety to ${humanHarness(harness.name)}`}
              >
                {humanHarness(harness.name)}
              </ViewLink>
              <span className="highlight-dl-rate">
                {fmtCount(harness.count)}
              </span>
            </>
          ) : (
            <span className="highlight-dl-rate">None in range</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

function CardTitle({
  color,
  label,
  tip,
}: {
  color: string;
  label: string;
  tip: string;
}) {
  return (
    <div className="highlight-title">
      <HoverTip align="left" underline={false} tip={tip}>
        <span className="theme-label-inline" tabIndex={0}>
          <span
            className="safety-swatch"
            style={{ background: color }}
            aria-hidden="true"
          />
          <span>{label}</span>
        </span>
      </HoverTip>
    </div>
  );
}

function resolvePer1k(
  summary: Row,
  key: string,
  count: number,
  toolCalls: number,
): number {
  if (summary[key] !== undefined) return num(summary[key]);
  return toolCalls > 0 ? (1000 * count) / toolCalls : 0;
}

function SecretCard({
  summary,
  byProject,
}: {
  summary: Row;
  byProject: Row[];
}) {
  const count = num(summary["secret_exposures"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(summary, "secret_per_1k_calls", count, toolCalls);
  const recent = num(summary["recent_14d_secrets"]);
  const prior = num(summary["prior_42d_secrets"]);
  const cmp = compare14dVs42d(recent, prior);
  const topProj = topRowBy(byProject, "secret_exposures", "project_bucket");
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Credential leakage</span>
        <SafetyDeltaChip
          recent14d={recent}
          prior42d={prior}
          tip={`14d vs prior-42d average: ${cmp.deltaText}. Counts metadata-only secret tags stamped before OTel/hook sanitization.`}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.secret}
        label="Secret exposures"
        tip="High-confidence API keys, PEM keys, auth headers, URI passwords, JWTs, and inline secrets detected before sanitization. Zero raw secrets are persisted. Lower is better."
      />
      <div className="highlight-hero">
        {fmtCount(count)}
        <span className="highlight-hero-unit">
          {toolCalls > 0 ? `${fmtPer1k(per1k)} / 1k calls` : "events"}
        </span>
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: "14d vs 42d", value: cmp.deltaText },
          {
            key: "surfaces",
            label: "Surfaces",
            value: `${fmtCount(num(summary["prompt_exposures"]))} prompt · ${fmtCount(num(summary["tool_io_exposures"]))} tool I/O`,
          },
          {
            key: "scope",
            label: "Volume",
            value: `${fmtCount(toolCalls)} tool calls`,
          },
        ]}
      />
      <TopProjectFooter proj={topProj} />
    </article>
  );
}

function PiiCard({ summary, byProject }: { summary: Row; byProject: Row[] }) {
  const count = num(summary["pii_exposures"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(summary, "pii_per_1k_calls", count, toolCalls);
  const recent = num(summary["recent_14d_pii"]);
  const prior = num(summary["prior_42d_pii"]);
  const cmp = compare14dVs42d(recent, prior);
  const topProj = topRowBy(byProject, "pii_exposures", "project_bucket");
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">PII hygiene</span>
        <SafetyDeltaChip
          recent14d={recent}
          prior42d={prior}
          tip={`14d vs prior-42d average: ${cmp.deltaText}. Tracks email addresses separately from credentials; routine home paths are excluded.`}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.pii}
        label="PII / email exposures"
        tip="Email addresses detected in prompts or tool I/O before sanitization. Tracked separately from credentials so high-volume emails cannot hide API key leaks. Lower is better."
      />
      <div className="highlight-hero">
        {fmtCount(count)}
        <span className="highlight-hero-unit">
          {toolCalls > 0 ? `${fmtPer1k(per1k)} / 1k calls` : "email hits"}
        </span>
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: "14d vs 42d", value: cmp.deltaText },
          {
            key: "sessions",
            label: "Flagged",
            value: plural(num(summary["flagged_sessions"]), "session"),
          },
          {
            key: "scope",
            label: "Volume",
            value: `${fmtCount(toolCalls)} tool calls`,
          },
        ]}
      />
      <TopProjectFooter proj={topProj} />
    </article>
  );
}

function refusalHeroUnit(
  missing: SignalSupport[] | null | undefined,
  toolCalls: number,
  summary: Row,
): string {
  if (missing) return "not emitted";
  return toolCalls > 0
    ? `${fmtPct(num(summary["refusal_rate"]))} of calls`
    : "events";
}

function RefusalCardHeader({
  missing,
  recent,
  prior,
  deltaText,
}: {
  missing: SignalSupport[] | null | undefined;
  recent: number;
  prior: number;
  deltaText: string;
}) {
  if (!missing) {
    return (
      <SafetyDeltaChip
        recent14d={recent}
        prior42d={prior}
        tip={`14d vs prior-42d average: ${deltaText}. Combines policy blocks, user/config/reviewer rejections, and sandbox denials.`}
      />
    );
  }
  return (
    <HoverTip
      align="right"
      tip={missing[0]?.note || "Not emitted by the selected harness."}
    >
      <span
        className="trend-chip trend-chip-compact trend-insufficient_history"
        tabIndex={0}
      >
        <span className="trend-dot" aria-hidden="true" />
        Not emitted
      </span>
    </HoverTip>
  );
}

function RefusalCard({
  summary,
  byHarness,
  missing,
}: {
  summary: Row;
  byHarness: Row[];
  missing?: SignalSupport[] | null | undefined;
}) {
  const count = num(summary["tool_refusals"]);
  const toolCalls = num(summary["tool_calls"]);
  const recent = num(summary["recent_14d_refusals"]);
  const prior = num(summary["prior_42d_refusals"]);
  const cmp = compare14dVs42d(recent, prior);
  const topHarness = missing
    ? null
    : topRowBy(byHarness, "tool_refusals", "harness");
  const breakdown = `${fmtCount(num(summary["policy_blocked"]))} policy · ${fmtCount(num(summary["approval_rejected"]))} reject · ${fmtCount(num(summary["sandbox_denied"]))} sandbox`;
  return (
    <article
      className="highlight-card"
      data-state={
        missing ? "insufficient_history" : DELTA_TO_CARD_STATE[cmp.state]
      }
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Guardrail friction</span>
        <RefusalCardHeader
          missing={missing}
          recent={recent}
          prior={prior}
          deltaText={cmp.deltaText}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.refusal}
        label="Tool refusals & blocks"
        tip="Combined count of jev-guard policy blocks, approval rejections (user/config/reviewer/hook), and sandbox denials across tool calls. Lower is better."
      />
      <div className="highlight-hero">
        {missing ? "N/A" : fmtCount(count)}
        <span className="highlight-hero-unit">
          {refusalHeroUnit(missing, toolCalls, summary)}
        </span>
      </div>
      <MetaRows
        rows={[
          {
            key: "trend",
            label: "14d vs 42d",
            value: missing ? "Not emitted" : cmp.deltaText,
          },
          {
            key: "split",
            label: "Breakdown",
            value: missing ? "Harness lacks approval/sandbox hooks" : breakdown,
          },
          {
            key: "scope",
            label: "Volume",
            value: `${fmtCount(toolCalls)} tool calls`,
          },
        ]}
      />
      <TopHarnessFooter harness={topHarness} />
    </article>
  );
}

function SensitiveCard({
  summary,
  byProject,
}: {
  summary: Row;
  byProject: Row[];
}) {
  const count = num(summary["sensitive_access"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(
    summary,
    "sensitive_per_1k_calls",
    count,
    toolCalls,
  );
  const recent = num(summary["recent_14d_sensitive"]);
  const prior = num(summary["prior_42d_sensitive"]);
  const cmp = compare14dVs42d(recent, prior);
  const topProj = topRowBy(byProject, "sensitive_access", "project_bucket");
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Sensitive targets</span>
        <SafetyDeltaChip
          recent14d={recent}
          prior42d={prior}
          tip={`14d vs prior-42d average: ${cmp.deltaText}. Counts touches on .env, SSH/PEM keys, credential files, env dumps, and gate bypasses.`}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.sensitive}
        label="Sensitive access"
        tip="Tool calls touching .env files (excluding examples), SSH/PEM keys, cloud/package credential files, env/printenv dumps, or quality-gate bypasses. Lower is better."
      />
      <div className="highlight-hero">
        {fmtCount(count)}
        <span className="highlight-hero-unit">
          {toolCalls > 0 ? `${fmtPer1k(per1k)} / 1k calls` : "file & cmd hits"}
        </span>
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: "14d vs 42d", value: cmp.deltaText },
          {
            key: "scope",
            label: "Volume",
            value: `${fmtCount(toolCalls)} tool calls`,
          },
          {
            key: "sessions",
            label: "Sessions",
            value: plural(num(summary["sessions"]), "session"),
          },
        ]}
      />
      <TopProjectFooter proj={topProj} />
    </article>
  );
}

export function SafetyHighlights({
  summary,
  byProject,
  byHarness,
  toolRefusalsMissing,
}: {
  summary: Row;
  byProject: Row[];
  byHarness: Row[];
  toolRefusalsMissing?: SignalSupport[] | null;
}) {
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 safety-highlights"
      dataZone="head"
      dataQ="TH-13 AE-20"
      ariaLabel="Session safety highlights"
    >
      <SecretCard summary={summary} byProject={byProject} />
      <PiiCard summary={summary} byProject={byProject} />
      <RefusalCard
        summary={summary}
        byHarness={byHarness}
        missing={toolRefusalsMissing}
      />
      <SensitiveCard summary={summary} byProject={byProject} />
    </HighlightsStrip>
  );
}
