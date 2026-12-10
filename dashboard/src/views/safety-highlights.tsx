import type { ReactNode } from "react";
import type { Harness, Row } from "../contracts";
import { HighlightsStrip, HoverTip, ViewLink } from "../components";
import { fmtCount, fmtPct, num, plural } from "../format";
import {
  compare14dVs42d,
  humanHarness,
  SAFETY_COLORS,
  topRowBy,
  type DeltaState,
} from "./safety-helpers";

const DELTA_TO_CHIP: Record<DeltaState, string> = {
  worsening: "trend-worsening_emerging",
  improving: "trend-improving_partial",
  stable: "trend-persistent_flat",
  low_sample: "trend-insufficient_history",
};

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

export function SafetyHighlights({
  summary,
  byProject,
  byHarness,
}: {
  summary: Row;
  byProject: Row[];
  byHarness: Row[];
}) {
  const secretCount = num(summary["secret_exposures"]);
  const piiCount = num(summary["pii_exposures"]);
  const refusalCount = num(summary["tool_refusals"]);
  const sensitiveCount = num(summary["sensitive_access"]);
  const flaggedSessions = num(summary["flagged_sessions"]);
  const toolCalls = num(summary["tool_calls"]);
  const secretPer1k = num(summary["secret_per_1k_calls"]);
  const refusalRate = num(summary["refusal_rate"]);

  const promptExposures = num(summary["prompt_exposures"]);
  const toolIoExposures = num(summary["tool_io_exposures"]);
  const policyBlocked = num(summary["policy_blocked"]);
  const approvalRejected = num(summary["approval_rejected"]);
  const sandboxDenied = num(summary["sandbox_denied"]);

  const secretCmp = compare14dVs42d(
    num(summary["recent_14d_secrets"]),
    num(summary["prior_42d_secrets"]),
  );
  const piiCmp = compare14dVs42d(
    num(summary["recent_14d_pii"]),
    num(summary["prior_42d_pii"]),
  );
  const refusalCmp = compare14dVs42d(
    num(summary["recent_14d_refusals"]),
    num(summary["prior_42d_refusals"]),
  );
  const sensitiveCmp = compare14dVs42d(
    num(summary["recent_14d_sensitive"]),
    num(summary["prior_42d_sensitive"]),
  );

  const topSecretProj = topRowBy(
    byProject,
    "secret_exposures",
    "project_bucket",
  );
  const topPiiProj = topRowBy(byProject, "pii_exposures", "project_bucket");
  const topRefusalHarness = topRowBy(byHarness, "tool_refusals", "harness");
  const topSensitiveProj = topRowBy(
    byProject,
    "sensitive_access",
    "project_bucket",
  );

  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 safety-highlights"
      dataZone="head"
      dataQ="TH-13 AE-20"
      ariaLabel="Session safety highlights"
    >
      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-eyebrow">Credential leakage</span>
          <SafetyDeltaChip
            recent14d={num(summary["recent_14d_secrets"])}
            prior42d={num(summary["prior_42d_secrets"])}
            tip={`14d vs prior-42d average: ${secretCmp.deltaText}. Counts metadata-only secret tags stamped before OTel/hook sanitization.`}
          />
        </div>
        <div className="highlight-title">
          <span
            className="safety-swatch"
            style={{ background: SAFETY_COLORS.secret }}
            aria-hidden="true"
          />
          <span>Secret exposures</span>
        </div>
        <div className="highlight-hero">
          <span className="highlight-value">{fmtCount(secretCount)}</span>
          <span className="highlight-unit">
            {toolCalls > 0 ? `${secretPer1k.toFixed(2)} / 1k calls` : "events"}
          </span>
        </div>
        <MetaRows
          rows={[
            {
              key: "trend",
              label: "14d vs 42d",
              value: secretCmp.deltaText,
            },
            {
              key: "surfaces",
              label: "Surfaces",
              value: `${fmtCount(promptExposures)} prompt · ${fmtCount(toolIoExposures)} tool I/O`,
            },
          ]}
        />
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-worst">Top repo</dt>
            <dd>
              {topSecretProj ? (
                <>
                  <ViewLink
                    view="safety"
                    filterPatch={{ project_bucket: topSecretProj.name }}
                    ariaLabel={`Filter Safety to ${topSecretProj.name}`}
                  >
                    {topSecretProj.name}
                  </ViewLink>
                  <span className="highlight-dl-rate">
                    {fmtCount(topSecretProj.count)}
                  </span>
                </>
              ) : (
                <span className="highlight-dl-rate">None in range</span>
              )}
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-eyebrow">PII hygiene</span>
          <SafetyDeltaChip
            recent14d={num(summary["recent_14d_pii"])}
            prior42d={num(summary["prior_42d_pii"])}
            tip={`14d vs prior-42d average: ${piiCmp.deltaText}. Tracks email addresses separately from credentials; routine home paths are excluded.`}
          />
        </div>
        <div className="highlight-title">
          <span
            className="safety-swatch"
            style={{ background: SAFETY_COLORS.pii }}
            aria-hidden="true"
          />
          <span>PII / email exposures</span>
        </div>
        <div className="highlight-hero">
          <span className="highlight-value">{fmtCount(piiCount)}</span>
          <span className="highlight-unit">email events</span>
        </div>
        <MetaRows
          rows={[
            {
              key: "trend",
              label: "14d vs 42d",
              value: piiCmp.deltaText,
            },
            {
              key: "sessions",
              label: "Flagged",
              value: plural(flaggedSessions, "session"),
            },
          ]}
        />
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-worst">Top repo</dt>
            <dd>
              {topPiiProj ? (
                <>
                  <ViewLink
                    view="safety"
                    filterPatch={{ project_bucket: topPiiProj.name }}
                    ariaLabel={`Filter Safety to ${topPiiProj.name}`}
                  >
                    {topPiiProj.name}
                  </ViewLink>
                  <span className="highlight-dl-rate">
                    {fmtCount(topPiiProj.count)}
                  </span>
                </>
              ) : (
                <span className="highlight-dl-rate">None in range</span>
              )}
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-eyebrow">Guardrail friction</span>
          <SafetyDeltaChip
            recent14d={num(summary["recent_14d_refusals"])}
            prior42d={num(summary["prior_42d_refusals"])}
            tip={`14d vs prior-42d average: ${refusalCmp.deltaText}. Combines policy blocks, user/config/reviewer rejections, and sandbox denials.`}
          />
        </div>
        <div className="highlight-title">
          <span
            className="safety-swatch"
            style={{ background: SAFETY_COLORS.refusal }}
            aria-hidden="true"
          />
          <span>Tool refusals &amp; blocks</span>
        </div>
        <div className="highlight-hero">
          <span className="highlight-value">{fmtCount(refusalCount)}</span>
          <span className="highlight-unit">
            {toolCalls > 0 ? `${fmtPct(refusalRate)} of calls` : "events"}
          </span>
        </div>
        <MetaRows
          rows={[
            {
              key: "trend",
              label: "14d vs 42d",
              value: refusalCmp.deltaText,
            },
            {
              key: "split",
              label: "Breakdown",
              value: `${fmtCount(policyBlocked)} policy · ${fmtCount(approvalRejected)} reject · ${fmtCount(sandboxDenied)} sandbox`,
            },
          ]}
        />
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-only">Top harness</dt>
            <dd>
              {topRefusalHarness ? (
                <>
                  <ViewLink
                    view="safety"
                    filterPatch={{
                      harness: topRefusalHarness.name as Harness,
                    }}
                    ariaLabel={`Filter Safety to ${humanHarness(topRefusalHarness.name)}`}
                  >
                    {humanHarness(topRefusalHarness.name)}
                  </ViewLink>
                  <span className="highlight-dl-rate">
                    {fmtCount(topRefusalHarness.count)}
                  </span>
                </>
              ) : (
                <span className="highlight-dl-rate">None in range</span>
              )}
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-eyebrow">Sensitive targets</span>
          <SafetyDeltaChip
            recent14d={num(summary["recent_14d_sensitive"])}
            prior42d={num(summary["prior_42d_sensitive"])}
            tip={`14d vs prior-42d average: ${sensitiveCmp.deltaText}. Counts touches on .env, SSH/PEM keys, credential files, env dumps, and gate bypasses.`}
          />
        </div>
        <div className="highlight-title">
          <span
            className="safety-swatch"
            style={{ background: SAFETY_COLORS.sensitive }}
            aria-hidden="true"
          />
          <span>Sensitive access</span>
        </div>
        <div className="highlight-hero">
          <span className="highlight-value">{fmtCount(sensitiveCount)}</span>
          <span className="highlight-unit">file &amp; cmd hits</span>
        </div>
        <MetaRows
          rows={[
            {
              key: "trend",
              label: "14d vs 42d",
              value: sensitiveCmp.deltaText,
            },
            {
              key: "scope",
              label: "Scope",
              value: `${fmtCount(toolCalls)} tool calls`,
            },
          ]}
        />
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-worst">Top repo</dt>
            <dd>
              {topSensitiveProj ? (
                <>
                  <ViewLink
                    view="safety"
                    filterPatch={{ project_bucket: topSensitiveProj.name }}
                    ariaLabel={`Filter Safety to ${topSensitiveProj.name}`}
                  >
                    {topSensitiveProj.name}
                  </ViewLink>
                  <span className="highlight-dl-rate">
                    {fmtCount(topSensitiveProj.count)}
                  </span>
                </>
              ) : (
                <span className="highlight-dl-rate">None in range</span>
              )}
            </dd>
          </div>
        </dl>
      </article>
    </HighlightsStrip>
  );
}
