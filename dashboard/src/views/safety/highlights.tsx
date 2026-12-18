import type { ReactNode } from "react";
import type { Harness, Row, SignalSupport, WindowMode } from "../../contracts";
import { HighlightsStrip, HoverTip, ViewLink } from "../../components";
import {
  fmtCount,
  fmtPct,
  num,
  plural,
  windowBaselineLabels,
} from "../../format";
import { HeroDelta, safetyRatePair } from "../../visualizations/hero-delta";
import {
  compareRate14dVs42d,
  DELTA_TO_CARD_STATE,
  DELTA_TO_CHIP,
  fmtPer1k,
  humanHarness,
  SAFETY_COLORS,
  topRowBy,
  type CountComparison,
} from "./model";

function SafetyDeltaChip({
  cmp,
  tip,
}: {
  cmp: CountComparison;
  tip: ReactNode;
}) {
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
      <HoverTip align="left" tip={tip}>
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

function surfaceSplitValue(
  summary: Row,
  promptKey: string,
  toolKey: string,
  fallbackPromptKey: string,
  fallbackToolKey: string,
): string {
  const prompt =
    summary[promptKey] !== undefined
      ? num(summary[promptKey])
      : num(summary[fallbackPromptKey]);
  const toolIo =
    summary[toolKey] !== undefined
      ? num(summary[toolKey])
      : num(summary[fallbackToolKey]);
  return `${fmtCount(prompt)} prompt · ${fmtCount(toolIo)} tool I/O`;
}

function SecretCard({
  summary,
  byProject,
  trendLabel,
}: {
  summary: Row;
  byProject: Row[];
  trendLabel: string;
}) {
  const count = num(summary["secret_exposures"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(summary, "secret_per_1k_calls", count, toolCalls);
  const cmp = compareRate14dVs42d(
    num(summary["recent_14d_secrets"]),
    num(summary["prior_42d_secrets"]),
    num(summary["recent_14d_tool_calls"]),
    num(summary["prior_42d_tool_calls"]),
    "per1k",
  );
  const topProj = topRowBy(byProject, "secret_exposures", "project_bucket");
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Secret candidates</span>
        <SafetyDeltaChip
          cmp={cmp}
          tip={`${trendLabel} rate: ${cmp.deltaText}. Counts metadata-only pre-redaction secret pattern matches outside test/fixture contexts (spot-check flagged sessions to separate real keys from benign code lookalikes).`}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.secret}
        label="Secret exposures"
        tip="Pre-redaction API key, PEM key, auth header, URI password, JWT, and inline secret pattern matches outside test/fixture contexts. Zero raw secrets are persisted; spot-check flagged sessions to confirm true positives vs. benign code lookalikes."
      />
      <div className="highlight-hero">
        {fmtCount(count)}
        <span className="highlight-hero-unit">
          {toolCalls > 0 ? `${fmtPer1k(per1k)} / 1k calls` : "events"}
        </span>
        <HeroDelta
          {...safetyRatePair(
            summary,
            "recent_14d_secrets",
            "prior_42d_secrets",
          )}
          direction="lower"
          unit="per1k"
          windowLabel={trendLabel}
        />
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: trendLabel, value: cmp.deltaText },
          {
            key: "surfaces",
            label: "Surfaces",
            value: surfaceSplitValue(
              summary,
              "secret_prompt_exposures",
              "secret_tool_io_exposures",
              "prompt_exposures",
              "tool_io_exposures",
            ),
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

function FixtureWarningCard({
  summary,
  byProject,
  trendLabel,
}: {
  summary: Row;
  byProject: Row[];
  trendLabel: string;
}) {
  const count = num(summary["fixture_warnings"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(
    summary,
    "fixture_warnings_per_1k_calls",
    count,
    toolCalls,
  );
  const cmp = compareRate14dVs42d(
    num(summary["recent_14d_fixture_warnings"]),
    num(summary["prior_42d_fixture_warnings"]),
    num(summary["recent_14d_tool_calls"]),
    num(summary["prior_42d_tool_calls"]),
    "per1k",
  );
  const topProj = topRowBy(byProject, "fixture_warnings", "project_bucket");
  return (
    <article
      className="highlight-card safety-card-fixture"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
      data-tier="test_fixture_warning"
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Fixture spike monitor</span>
        <SafetyDeltaChip
          cmp={cmp}
          tip={`${trendLabel} fixture-warning rate: ${cmp.deltaText}. Monitors surges in test/fixture secret-like hits so real credentials hidden in tests still flag.`}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.fixtureWarning}
        label="Test-fixture warnings"
        tip="Secret-like matches inside test paths, test-runner commands, eval sandboxes, or synthetic canary snippets. Tracked separately from genuine compromises with an independent 14d-vs-42d spike monitor."
      />
      <div className="highlight-hero">
        {fmtCount(count)}
        <span className="highlight-hero-unit">
          {toolCalls > 0 ? `${fmtPer1k(per1k)} / 1k calls` : "warnings"}
        </span>
        <HeroDelta
          {...safetyRatePair(
            summary,
            "recent_14d_fixture_warnings",
            "prior_42d_fixture_warnings",
          )}
          direction="lower"
          unit="per1k"
          windowLabel={trendLabel}
        />
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: trendLabel, value: cmp.deltaText },
          {
            key: "spike",
            label: "Spike watch",
            value:
              cmp.state === "worsening"
                ? "Above baseline — spot-check fixtures"
                : "Within baseline",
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

function PiiCard({
  summary,
  byProject,
  trendLabel,
}: {
  summary: Row;
  byProject: Row[];
  trendLabel: string;
}) {
  const count = num(summary["pii_exposures"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(summary, "pii_per_1k_calls", count, toolCalls);
  const cmp = compareRate14dVs42d(
    num(summary["recent_14d_pii"]),
    num(summary["prior_42d_pii"]),
    num(summary["recent_14d_tool_calls"]),
    num(summary["prior_42d_tool_calls"]),
    "per1k",
  );
  const topProj = topRowBy(byProject, "pii_exposures", "project_bucket");
  const hasPiiSurfaces =
    summary["pii_prompt_exposures"] !== undefined ||
    summary["pii_tool_io_exposures"] !== undefined;
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">PII hygiene</span>
        <SafetyDeltaChip
          cmp={cmp}
          tip={`${trendLabel} rate: ${cmp.deltaText}. Tracks email addresses separately from credentials; routine home paths are excluded.`}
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
        <HeroDelta
          {...safetyRatePair(summary, "recent_14d_pii", "prior_42d_pii")}
          direction="lower"
          unit="per1k"
          windowLabel={trendLabel}
        />
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: trendLabel, value: cmp.deltaText },
          hasPiiSurfaces
            ? {
                key: "surfaces",
                label: "Surfaces",
                value: `${surfaceSplitValue(summary, "pii_prompt_exposures", "pii_tool_io_exposures", "pii_prompt_exposures", "pii_tool_io_exposures")}${num(summary["otel_attr_exposures"]) > 0 ? ` · ${fmtCount(num(summary["otel_attr_exposures"]))} OTel attr` : ""}`,
              }
            : {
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
  cmp,
  trendLabel,
}: {
  missing: SignalSupport[] | null | undefined;
  cmp: CountComparison;
  trendLabel: string;
}) {
  if (!missing) {
    return (
      <SafetyDeltaChip
        cmp={cmp}
        tip={`${trendLabel} rate: ${cmp.deltaText}. Combines policy blocks, user/config/reviewer rejections, and sandbox denials.`}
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
  trendLabel,
}: {
  summary: Row;
  byHarness: Row[];
  missing?: SignalSupport[] | null | undefined;
  trendLabel: string;
}) {
  const count = num(summary["tool_refusals"]);
  const toolCalls = num(summary["tool_calls"]);
  const cmp = compareRate14dVs42d(
    num(summary["recent_14d_refusals"]),
    num(summary["prior_42d_refusals"]),
    num(summary["recent_14d_tool_calls"]),
    num(summary["prior_42d_tool_calls"]),
    "pct",
  );
  const topHarness = missing
    ? null
    : topRowBy(byHarness, "tool_refusals", "harness");
  const breakdown = `${fmtCount(num(summary["policy_blocked"]))} policy · ${fmtCount(num(summary["approval_rejected"]))} rejected · ${fmtCount(num(summary["sandbox_denied"]))} sandbox`;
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
          cmp={cmp}
          trendLabel={trendLabel}
        />
      </div>
      <CardTitle
        color={SAFETY_COLORS.refusal}
        label="Tool refusals & blocks"
        tip="Combined count of policy blocks, approval rejections, and sandbox denials across tool calls."
      />
      <div className="highlight-hero">
        {missing ? "N/A" : fmtCount(count)}
        <span className="highlight-hero-unit">
          {refusalHeroUnit(missing, toolCalls, summary)}
        </span>
        {!missing && (
          <HeroDelta
            {...safetyRatePair(
              summary,
              "recent_14d_refusals",
              "prior_42d_refusals",
              100,
            )}
            direction="lower"
            unit="pp"
            windowLabel={trendLabel}
          />
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "trend",
            label: trendLabel,
            value: missing ? "Not emitted" : cmp.deltaText,
          },
          {
            key: "split",
            label: "Split",
            value: missing ? "Not emitted" : breakdown,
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
  trendLabel,
}: {
  summary: Row;
  byProject: Row[];
  trendLabel: string;
}) {
  const count = num(summary["sensitive_access"]);
  const toolCalls = num(summary["tool_calls"]);
  const per1k = resolvePer1k(
    summary,
    "sensitive_per_1k_calls",
    count,
    toolCalls,
  );
  const cmp = compareRate14dVs42d(
    num(summary["recent_14d_sensitive"]),
    num(summary["prior_42d_sensitive"]),
    num(summary["recent_14d_tool_calls"]),
    num(summary["prior_42d_tool_calls"]),
    "per1k",
  );
  const topProj = topRowBy(byProject, "sensitive_access", "project_bucket");
  return (
    <article
      className="highlight-card"
      data-state={DELTA_TO_CARD_STATE[cmp.state]}
    >
      <div className="highlight-head">
        <span className="highlight-kicker">Sensitive targets</span>
        <SafetyDeltaChip
          cmp={cmp}
          tip={`${trendLabel} rate: ${cmp.deltaText}. Counts touches on .env, SSH/PEM keys, credential files, env dumps, and gate bypasses.`}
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
        <HeroDelta
          {...safetyRatePair(
            summary,
            "recent_14d_sensitive",
            "prior_42d_sensitive",
          )}
          direction="lower"
          unit="per1k"
          align="right"
          windowLabel={trendLabel}
        />
      </div>
      <MetaRows
        rows={[
          { key: "trend", label: trendLabel, value: cmp.deltaText },
          {
            key: "scope",
            label: "Volume",
            value: `${fmtCount(toolCalls)} tool calls`,
          },
          {
            key: "tasks",
            label: num(summary["tasks"]) > 0 ? "Tasks" : "Sessions",
            value:
              num(summary["tasks"]) > 0
                ? plural(num(summary["tasks"]), "task")
                : plural(num(summary["sessions"]), "session"),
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
  windowMode = "calendar",
  unavailableReason,
}: {
  summary: Row;
  byProject: Row[];
  byHarness: Row[];
  toolRefusalsMissing?: SignalSupport[] | null;
  windowMode?: WindowMode | undefined;
  unavailableReason?: string | null | undefined;
}) {
  if (unavailableReason) {
    return (
      <section
        className="safety-highlights-error"
        role="alert"
        data-zone="head"
        data-q="TH-13 AE-20"
        aria-label="Session safety highlights"
      >
        <div className="safety-highlights-error-head">
          <strong>Safety summary unavailable</strong>
        </div>
        <p className="safety-highlights-error-body">{unavailableReason}</p>
      </section>
    );
  }
  const trendLabel = windowBaselineLabels(windowMode).compareCompact;
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-5 safety-highlights"
      dataZone="head"
      dataQ="TH-13 AE-20"
      ariaLabel="Session safety highlights"
    >
      <SecretCard
        summary={summary}
        byProject={byProject}
        trendLabel={trendLabel}
      />
      <FixtureWarningCard
        summary={summary}
        byProject={byProject}
        trendLabel={trendLabel}
      />
      <PiiCard
        summary={summary}
        byProject={byProject}
        trendLabel={trendLabel}
      />
      <RefusalCard
        summary={summary}
        byHarness={byHarness}
        missing={toolRefusalsMissing}
        trendLabel={trendLabel}
      />
      <SensitiveCard
        summary={summary}
        byProject={byProject}
        trendLabel={trendLabel}
      />
    </HighlightsStrip>
  );
}
