import type { ReactNode } from "react";
import type { SessionResponse } from "../../contracts";
import {
  CopyIdButton,
  HighlightsStrip,
  HoverTip,
  ViewLink,
} from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  plural,
  shortUuid7,
} from "../../format";
import {
  humanHarnessName,
  type OutcomeTier,
  type SessionSummary,
} from "./model";
import { CopySessionCliButton } from "./session-actions";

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

function FooterRows({
  rows,
}: {
  rows: { key: string; label: ReactNode; value: ReactNode }[];
}) {
  return (
    <dl className="highlight-dl">
      {rows.map((row) => (
        <div key={row.key} className="highlight-dl-row">
          <dt className="highlight-meta-dt">{row.label}</dt>
          <dd className="highlight-meta-dd">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function dotClassForTier(tier: OutcomeTier): string {
  if (tier === "healthy") return "highlight-dot-ok ses-dot-ok";
  if (tier === "amber") return "highlight-dot-warn ses-dot-warn";
  if (tier === "critical") return "highlight-dot-bad ses-dot-bad";
  return "highlight-dot-neutral ses-dot-neutral";
}

function StatusBadge({
  tier,
  label,
  tip,
}: {
  tier: OutcomeTier;
  label: string;
  tip: ReactNode;
}) {
  return (
    <HoverTip align="right" tip={tip}>
      <span
        className="highlight-tag ses-status-tag"
        data-tier={tier}
        tabIndex={0}
        aria-label={`${label} (${tier})`}
      >
        <span
          className={`highlight-dot ${dotClassForTier(tier)}`}
          aria-hidden="true"
        />
        {label}
      </span>
    </HoverTip>
  );
}

function SessionCoverageItem({
  historicalHorizonDays,
  partialTurns,
}: {
  historicalHorizonDays: number | null;
  partialTurns: boolean;
}) {
  if (historicalHorizonDays === null) return null;
  return (
    <div className="ses-identity-item">
      <dt>Coverage</dt>
      <dd>
        <HoverTip
          align="right"
          tip={
            partialTurns
              ? `Session started before the ${historicalHorizonDays}-day diagnostics snapshot horizon. Retained turns cover the last ${historicalHorizonDays} days; usage, model calls, tool calls, and signals cover the full session.`
              : `Session predates the ${historicalHorizonDays}-day diagnostics snapshot horizon; per-turn diagnostics are unavailable, while usage, model calls, tool calls, and signals remain available.`
          }
        >
          <span className="ses-coverage-tag" tabIndex={0}>
            {partialTurns
              ? `Partial turn history (last ${historicalHorizonDays}d)`
              : `Beyond ${historicalHorizonDays}d turn horizon`}
          </span>
        </HoverTip>
      </dd>
    </div>
  );
}

function resolveSessionHost(
  hostName: string | undefined,
  response: SessionResponse,
): string {
  if (hostName !== undefined) return hostName.trim();
  const raw =
    response.data["head_counts"]?.[0]?.["host_name"] ??
    response.data["tasks"]?.[0]?.["host_name"] ??
    "";
  return String(raw).trim();
}

function SessionProjectIdentityItems({ summary }: { summary: SessionSummary }) {
  const primaryProject = summary.projects[0];
  if (!primaryProject) return null;
  const extraProjects = Math.max(0, summary.projects.length - 1);
  return (
    <>
      <div className="ses-identity-item">
        <dt>Project</dt>
        <dd>
          <HoverTip
            align="left"
            tip={
              <>
                <strong>{primaryProject.bucket}</strong>
                {primaryProject.classLabel
                  ? ` (${primaryProject.classLabel})`
                  : ""}
                {extraProjects > 0
                  ? ` · plus ${plural(extraProjects, "other project")} in this session`
                  : ""}
                . Click to open Overview scoped to this project.
              </>
            }
          >
            <ViewLink
              view="overview"
              filterPatch={{ project_bucket: primaryProject.bucket }}
              ariaLabel={`Open Overview for ${primaryProject.bucket}`}
            >
              {primaryProject.bucket}
            </ViewLink>
          </HoverTip>
        </dd>
      </div>
      {primaryProject.classLabel && (
        <div className="ses-identity-item">
          <dt>Class</dt>
          <dd>{primaryProject.classLabel}</dd>
        </div>
      )}
    </>
  );
}

export function SessionIdentityStrip({
  response,
  summary,
  hostName,
  historicalHorizonDays,
  partialTurns,
  onSelectSafety,
}: {
  response: SessionResponse;
  summary: SessionSummary;
  hostName?: string | undefined;
  historicalHorizonDays: number | null;
  partialTurns: boolean;
  onSelectSafety?: (() => void) | undefined;
}) {
  const resolvedHost = resolveSessionHost(hostName, response);
  return (
    <dl
      className="ses-identity"
      data-zone="given"
      data-q="Q29"
      aria-label="Session identity and scope"
    >
      <div className="ses-identity-item">
        <dt>Session</dt>
        <dd data-kind="id">
          <code title={response.session}>{shortUuid7(response.session)}</code>
          <CopyIdButton value={response.session} />
          <CopySessionCliButton
            harness={response.harness}
            session={response.session}
          />
        </dd>
      </div>
      <div className="ses-identity-item">
        <dt>Harness</dt>
        <dd>{humanHarnessName(response.harness)}</dd>
      </div>
      {resolvedHost && (
        <div className="ses-identity-item">
          <dt>Host</dt>
          <dd>{resolvedHost}</dd>
        </div>
      )}
      <SessionProjectIdentityItems summary={summary} />
      {summary.firstStarted && (
        <div className="ses-identity-item">
          <dt>Started</dt>
          <dd>{summary.firstStarted}</dd>
        </div>
      )}
      {summary.safetyTotal > 0 && (
        <div className="ses-identity-item">
          <dt>Safety</dt>
          <dd>
            <button
              type="button"
              className="ses-safety-tag"
              onClick={onSelectSafety}
              title="Open the Safety tab to inspect metadata-only exposure, refusal, and sensitive access events"
            >
              {plural(summary.safetyTotal, "safety event")}
            </button>
          </dd>
        </div>
      )}
      <SessionCoverageItem
        historicalHorizonDays={historicalHorizonDays}
        partialTurns={partialTurns}
      />
    </dl>
  );
}

function outcomeStatusProps(summary: SessionSummary): {
  tier: OutcomeTier;
  label: string;
  tip: string;
} {
  const turnLegend =
    "Turn outcome tier — Clean (0 issues) · Friction (>=1 corrected, steered, or frustrated) · Critical (>=1 interrupted, errored, ended on failed tool, corrected with frustration, or abandoned red; recovered tool failures are tracked in Tool reliability).";
  if (summary.taskTotal === 0) {
    return {
      tier: "neutral",
      label: "No turns",
      tip: "No per-turn task diagnostics are available in this session.",
    };
  }
  if (summary.criticalTurns > 0) {
    return {
      tier: "critical",
      label: "Critical",
      tip: `${turnLegend} This session: ${plural(summary.criticalTurns, "critical turn")} and ${plural(summary.frictionTurns, "friction turn")} of ${fmtCount(summary.taskTotal)}.`,
    };
  }
  if (summary.frictionTurns > 0) {
    return {
      tier: "amber",
      label: "Friction",
      tip: `${turnLegend} This session: ${plural(summary.frictionTurns, "friction turn")} of ${fmtCount(summary.taskTotal)}.`,
    };
  }
  return {
    tier: "healthy",
    label: "Clean",
    tip: `${turnLegend} This session: 0 critical or friction turns.`,
  };
}

function TurnsHighlightCard({
  summary,
  historicalHorizonDays,
  partialTurns,
}: {
  summary: SessionSummary;
  historicalHorizonDays: number | null;
  partialTurns: boolean;
}) {
  const status = outcomeStatusProps(summary);
  const issueTurns = summary.frictionTurns + summary.criticalTurns;
  const cleanPct =
    summary.taskTotal > 0 ? (summary.cleanTurns / summary.taskTotal) * 100 : 0;
  const issuePct =
    summary.taskTotal > 0 ? (issueTurns / summary.taskTotal) * 100 : 0;
  const unitText = partialTurns
    ? `retained (last ${historicalHorizonDays} days)`
    : summary.taskTotal === 1
      ? "turn"
      : "turns";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Turn outcomes</span>
        <StatusBadge {...status} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="theme-icon-badge"
            data-theme="models"
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Recorded user-prompt turns in this session, broken down by clean vs. problematic outcomes."
          >
            <span tabIndex={0}>Session trajectory</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtCount(summary.taskTotal)}{" "}
        <span className="highlight-hero-unit">{unitText}</span>
      </div>
      <MetaRows
        rows={[
          {
            key: "clean",
            label: "Accepted turns ↑",
            value:
              summary.taskTotal > 0
                ? `${fmtCount(summary.cleanTurns)} (${fmtPct(cleanPct, 0)})`
                : "0",
          },
          {
            key: "issues",
            label: "Friction / critical ↓",
            value:
              summary.taskTotal > 0
                ? `${fmtCount(issueTurns)} (${fmtPct(issuePct, 0)})`
                : "0",
          },
        ]}
      />
      <FooterRows
        rows={[
          {
            key: "regime",
            label: "Top regime",
            value: summary.dominantRegime ? (
              <HoverTip
                align="right"
                tip={`${summary.dominantRegime}: ${plural(summary.dominantRegimeCount, "turn")} of ${fmtCount(summary.taskTotal)} recorded turns.`}
              >
                <span className="ses-dd-text" tabIndex={0}>
                  {summary.dominantRegime}
                </span>
              </HoverTip>
            ) : (
              ""
            ),
          },
          {
            key: "duration",
            label: (
              <HoverTip
                align="left"
                underline
                tip="Sum of active turn durations across this session (excludes idle wall-clock gaps between turns)."
              >
                <span tabIndex={0}>Active time</span>
              </HoverTip>
            ),
            value:
              summary.totalDurationSec > 0
                ? fmtSeconds(summary.totalDurationSec)
                : "",
          },
        ]}
      />
    </article>
  );
}

function cacheStatusProps(summary: SessionSummary) {
  if (summary.cacheHitRate === null) {
    return {
      tier: "neutral" as const,
      label: summary.hasUsageRows ? "No input" : "Turn sum",
      tip: summary.hasUsageRows
        ? "No input tokens recorded on usage events to compute a cache hit rate."
        : "Summed from retained per-turn token totals (no usage-event cache breakdown recorded).",
    };
  }
  if (summary.cacheHitRate >= 80) {
    return {
      tier: "healthy" as const,
      label: "High cache",
      tip: `Cache tier — High (>=80% input cached) · Mid (50–79%) · Low (<50%). This session: ${fmtPct(summary.cacheHitRate)} (${fmtTokens(summary.usageCached)} of ${fmtTokens(summary.usageInput)} input). Higher is better ↑.`,
    };
  }
  if (summary.cacheHitRate >= 50) {
    return {
      tier: "amber" as const,
      label: "Mid cache",
      tip: `Cache tier — High (>=80% input cached) · Mid (50–79%) · Low (<50%). This session: ${fmtPct(summary.cacheHitRate)} (${fmtTokens(summary.usageCached)} of ${fmtTokens(summary.usageInput)} input). Higher is better ↑.`,
    };
  }
  return {
    tier: "critical" as const,
    label: "Low cache",
    tip: `Cache tier — High (>=80% input cached) · Mid (50–79%) · Low (<50%). This session: ${fmtPct(summary.cacheHitRate)} (${fmtTokens(summary.usageCached)} of ${fmtTokens(summary.usageInput)} input). Higher is better ↑.`,
  };
}

function TokenSpendHighlightCard({ summary }: { summary: SessionSummary }) {
  const status = cacheStatusProps(summary);

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Token volume &amp; cache</span>
        <StatusBadge {...status} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="theme-icon-badge"
            data-theme="context"
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Total input and output tokens in this session and how much input was reused from prompt cache."
          >
            <span tabIndex={0}>Usage efficiency</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        <HoverTip
          align="left"
          tip={`Input (${fmtTokens(summary.usageInput)}) + Output (${fmtTokens(summary.usageOutput)}) = ${fmtTokens(summary.usageTotal)} total tokens across the full session.`}
        >
          <span tabIndex={0}>{fmtTokens(summary.usageTotal)}</span>
        </HoverTip>{" "}
        <span className="highlight-hero-unit">tokens</span>
      </div>
      <MetaRows
        rows={[
          {
            key: "cache",
            label: (
              <HoverTip
                align="left"
                underline
                tip={`Share of ${fmtTokens(summary.usageInput)} input tokens served from prompt cache (${fmtTokens(summary.usageCached)} cached). Higher is better ↑.`}
              >
                <span tabIndex={0}>Cache hit (input) ↑</span>
              </HoverTip>
            ),
            value:
              summary.cacheHitRate !== null ? fmtPct(summary.cacheHitRate) : "",
          },
          {
            key: "uncached",
            label: summary.hasUsageRows ? "Uncached input" : "Input tokens",
            value:
              summary.usageInput > 0
                ? `${fmtTokens(summary.usageUncached)} tokens`
                : "",
          },
        ]}
      />
      <FooterRows
        rows={[
          {
            key: "output",
            label: "Output tokens",
            value:
              summary.usageOutput > 0
                ? `${fmtTokens(summary.usageOutput)} tokens`
                : "",
          },
          {
            key: "model",
            label: "Primary model",
            value: summary.primaryModel ? (
              <HoverTip
                align="right"
                tip={`${summary.primaryModel} (${summary.primaryEffort} effort)${summary.usageOperations > 0 ? ` · ${plural(summary.usageOperations, "usage event")}` : ""}.`}
              >
                <span tabIndex={0}>{summary.primaryModel}</span>
              </HoverTip>
            ) : (
              ""
            ),
          },
        ]}
      />
    </article>
  );
}

function toolStatusProps(summary: SessionSummary) {
  if (summary.callTotal === 0) {
    return {
      tier: "neutral" as const,
      label: "No calls",
      tip: "No tool calls were recorded in this session.",
    };
  }
  const hasFailures = summary.failedCalls > 0 || summary.modelCallsFailed > 0;
  const failLegend =
    "Tool reliability tier — Clean (0% failed) · Low fail (<2% failed, 0 model errors) · Watch (2–4.9% failed or model error) · High fail (>=5% failed).";
  if (!hasFailures) {
    return {
      tier: "healthy" as const,
      label: "Clean",
      tip: `${failLegend} This session: 0 failed of ${fmtCount(summary.callTotal)} tool calls. Lower is better ↓.`,
    };
  }
  if (summary.toolFailRate !== null && summary.toolFailRate >= 5) {
    return {
      tier: "critical" as const,
      label: "High fail",
      tip: `${failLegend} This session: ${fmtPct(summary.toolFailRate)} (${fmtCount(summary.failedCalls)} of ${fmtCount(summary.callTotal)} tool calls). Lower is better ↓.`,
    };
  }
  if (
    summary.toolFailRate !== null &&
    summary.toolFailRate < 2 &&
    summary.modelCallsFailed === 0
  ) {
    return {
      tier: "healthy" as const,
      label: "Low fail",
      tip: `${failLegend} This session: ${fmtPct(summary.toolFailRate)} (${fmtCount(summary.failedCalls)} of ${fmtCount(summary.callTotal)} tool calls). Lower is better ↓.`,
    };
  }
  return {
    tier: "amber" as const,
    label: "Watch",
    tip: `${failLegend} This session: ${fmtPct(summary.toolFailRate)} (${fmtCount(summary.failedCalls)} of ${fmtCount(summary.callTotal)} tool calls${summary.modelCallsFailed > 0 ? `, ${plural(summary.modelCallsFailed, "model error")}` : ""}). Lower is better ↓.`,
  };
}

function formatModelCallsSummary(summary: SessionSummary): string {
  if (summary.modelCallsTotal === 0) return "";
  if (summary.modelCallsFailed > 0) {
    return `${fmtCount(summary.modelCallsTotal)} (${fmtCount(summary.modelCallsFailed)} err)`;
  }
  if (summary.modelCallsCancelled > 0) {
    return `${fmtCount(summary.modelCallsTotal)} (${fmtCount(summary.modelCallsCancelled)} cancelled)`;
  }
  return plural(summary.modelCallsTotal, "call");
}

function ToolReliabilityHighlightCard({
  summary,
}: {
  summary: SessionSummary;
}) {
  const status = toolStatusProps(summary);
  const modelCallsText = formatModelCallsSummary(summary);
  const ttftSuffix =
    summary.weightedTtftSec !== null
      ? ` · Median TTFT: ${fmtSeconds(summary.weightedTtftSec)}`
      : "";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Tool reliability</span>
        <StatusBadge {...status} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="theme-icon-badge"
            data-theme="tools"
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Tool calls executed during this session and how many ended in failure or refusal."
          >
            <span tabIndex={0}>Execution &amp; calls</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {summary.toolFailRate !== null ? (
          <>
            <HoverTip
              align="left"
              tip={`Lower is better ↓: ${fmtCount(summary.failedCalls)} failed / ${fmtCount(summary.callTotal)} tool calls (${fmtPct(summary.toolFailRate)}).`}
            >
              <span tabIndex={0}>{fmtPct(summary.toolFailRate)}</span>
            </HoverTip>{" "}
            <span className="highlight-hero-unit">fail rate ↓</span>
          </>
        ) : (
          <>
            0 <span className="highlight-hero-unit">tool calls</span>
          </>
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "calls",
            label: "Tool calls",
            value: plural(summary.callTotal, "call"),
          },
          {
            key: "failed",
            label: "Failed calls",
            value: plural(summary.failedCalls, "call"),
          },
        ]}
      />
      <FooterRows
        rows={[
          { key: "mcalls", label: "Model calls", value: modelCallsText },
          {
            key: "p50",
            label: "Median model call ↓",
            value:
              summary.weightedP50Sec !== null ? (
                <HoverTip
                  align="right"
                  tip={`Weighted median (P50) provider model call duration: ${fmtSeconds(summary.weightedP50Sec)}${ttftSuffix}. Lower is better ↓.`}
                >
                  <span tabIndex={0}>{fmtSeconds(summary.weightedP50Sec)}</span>
                </HoverTip>
              ) : (
                ""
              ),
          },
        ]}
      />
    </article>
  );
}

function verificationStatusProps(summary: SessionSummary) {
  const verifyLegend =
    "Quality & handoff tier — Verified (all source-edit turns verified green, 0 friction, 0 abandoned red checks) · Partial verify (some source-edit turns unverified) · Unverified (0 source-edit turns verified green) · Friction (>=1 assistant-friction turn) · Red verify (>=1 turn ending with an abandoned red check).";
  if (summary.abandonedRedTurns > 0) {
    return {
      tier: "critical" as const,
      label: "Red verify",
      tip: `${verifyLegend} This session: ${plural(summary.abandonedRedTurns, "turn")} with abandoned red checks. Lower is better ↓.`,
    };
  }
  if (summary.assistantFrictionTurns > 0) {
    return {
      tier: "amber" as const,
      label: "Friction",
      tip: `${verifyLegend} This session: ${fmtCount(summary.assistantFrictionTurns)} of ${fmtCount(summary.labelledFollowUps)} labelled follow-ups with assistant friction. Lower is better ↓.`,
    };
  }
  if (summary.editedTurns > 0) {
    if (summary.verifiedEdits === 0) {
      return {
        tier: "amber" as const,
        label: "Unverified",
        tip: `${verifyLegend} This session: 0 of ${fmtCount(summary.editedTurns)} source-edit turns verified green.`,
      };
    }
    if (summary.verifiedEdits < summary.editedTurns) {
      return {
        tier: "amber" as const,
        label: "Partial verify",
        tip: `${verifyLegend} This session: ${fmtCount(summary.verifiedEdits)} of ${fmtCount(summary.editedTurns)} source-edit turns verified green.`,
      };
    }
    return {
      tier: "healthy" as const,
      label: "Verified",
      tip: `${verifyLegend} This session: ${fmtCount(summary.verifiedEdits)} of ${fmtCount(summary.editedTurns)} source-edit turns verified green with zero recorded assistant friction.`,
    };
  }
  return {
    tier: "neutral" as const,
    label: "No edits",
    tip: `${verifyLegend} No source-editing turns recorded in this session.`,
  };
}

function VerificationFrictionHighlightCard({
  summary,
}: {
  summary: SessionSummary;
}) {
  const status = verificationStatusProps(summary);

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Verification &amp; friction</span>
        <StatusBadge {...status} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="theme-icon-badge"
            data-theme="verification"
            aria-hidden="true"
          />
          <HoverTip
            align="right"
            tip="Share of source-editing turns verified green after the final edit, or user friction signals when no edits occurred."
          >
            <span tabIndex={0}>Quality &amp; handoffs</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {summary.verifiedEditRate !== null ? (
          <>
            <HoverTip
              align="right"
              tip={`Higher is better ↑: ${fmtCount(summary.verifiedEdits)} of ${fmtCount(summary.editedTurns)} source-editing turns verified green after final edit.`}
            >
              <span tabIndex={0}>{fmtPct(summary.verifiedEditRate, 0)}</span>
            </HoverTip>{" "}
            <span className="highlight-hero-unit">verified edits ↑</span>
          </>
        ) : (
          <>
            {fmtCount(summary.signalTotal)}{" "}
            <span className="highlight-hero-unit">
              {summary.signalTotal === 1 ? "user signal" : "user signals"}
            </span>
          </>
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "edited",
            label: "Source-edit turns",
            value:
              summary.taskTotal > 0
                ? `${fmtCount(summary.editedTurns)} of ${fmtCount(summary.taskTotal)}`
                : "0",
          },
          {
            key: "abandoned",
            label: (
              <HoverTip
                align="right"
                underline
                tip="Turns that ended with a failing test or verification check still unresolved. Lower is better ↓."
              >
                <span tabIndex={0}>Abandoned red checks ↓</span>
              </HoverTip>
            ),
            value: plural(summary.abandonedRedTurns, "turn"),
          },
        ]}
      />
      <FooterRows
        rows={[
          {
            key: "friction",
            label: "Assistant friction ↓",
            value:
              summary.labelledFollowUps > 0 ? (
                <HoverTip
                  align="right"
                  tip={`${plural(summary.assistantFrictionTurns, "turn")} attributed to assistant friction out of ${plural(summary.labelledFollowUps, "labelled follow-up")}. Lower is better ↓.`}
                >
                  <span tabIndex={0}>
                    {fmtCount(summary.assistantFrictionTurns)} /{" "}
                    {fmtCount(summary.labelledFollowUps)} labelled
                  </span>
                </HoverTip>
              ) : (
                ""
              ),
          },
          {
            key: "signals",
            label: "User signals",
            value: plural(summary.signalTotal, "event"),
          },
        ]}
      />
    </article>
  );
}

export function SessionHighlights({
  summary,
  historicalHorizonDays,
  partialTurns,
}: {
  summary: SessionSummary;
  historicalHorizonDays: number | null;
  partialTurns: boolean;
}) {
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 ses-highlights"
      dataZone="head"
      dataQ="Q29"
      ariaLabel="Session diagnostic highlights"
    >
      <TurnsHighlightCard
        summary={summary}
        historicalHorizonDays={historicalHorizonDays}
        partialTurns={partialTurns}
      />
      <TokenSpendHighlightCard summary={summary} />
      <ToolReliabilityHighlightCard summary={summary} />
      <VerificationFrictionHighlightCard summary={summary} />
    </HighlightsStrip>
  );
}
