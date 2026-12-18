import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SESSION_QUERIES, VIEW_QUERIES } from "../../server/views";
import { HeroDelta } from "../visualizations/hero-delta";
import { buildToolColumns } from "./safety/causes-columns";
import {
  formatAffectedTarget,
  rowTierBadge,
  SESSION_SAFETY_COLUMNS,
} from "./session/safety-drawer";
import {
  CopySessionCliButton,
  findTurnForTimestamp,
  formatUsageFooterSummary,
} from "./session/session-actions";
import { CORE_CONCEPTS } from "./glossary/catalog";

describe("goldfish pass regressions", () => {
  test("mcp_connections queries session_buckets_cache without nonexistent harness column", () => {
    const sql = VIEW_QUERIES.tools["mcp_connections"]!;
    expect(sql).toContain("introspection.session_buckets_cache");
    expect(sql).not.toContain(
      "SELECT harness, session_id FROM introspection.session_buckets_cache",
    );
    expect(sql).not.toContain("sbc.harness");
  });

  test("uncached_sessions aliases argMax project_bucket to avoid WHERE aggregation error", () => {
    const sql = VIEW_QUERIES.context["uncached_sessions"]!;
    expect(sql).toContain("AS latest_project_bucket");
    expect(sql).toContain(
      "coalesce(m.latest_project_bucket, '') AS project_bucket",
    );
  });

  test("instruction top_targets averages only emitted context_chars and exposes chars_emitted_loads", () => {
    const sql = VIEW_QUERIES.instruction["top_targets"]!;
    expect(sql).toContain("avgIf(il.context_chars, il.context_chars > 0)");
    expect(sql).toContain("chars_emitted_loads");
  });

  test("session usage query folds codex_spawn_sessions child subagents and tracks subagent_tokens", () => {
    const sql = SESSION_QUERIES["usage"]!;
    expect(sql).toContain("introspection.codex_spawn_sessions");
    expect(sql).toContain("subagent_tokens");
    expect(sql).toContain("subagent_sessions");
  });

  test("Safety tool columns always keep total_events in Safety events bar even when sorted by refusals", () => {
    const cols = buildToolColumns("tool_refusals", 100, null, () => {});
    const eventsCol = cols.find((c) => c.label === "Safety events")!;
    const html = renderToStaticMarkup(
      <>
        {eventsCol.render!({
          total_events: 26,
          tool_refusals: 0,
          secret_exposures: 26,
        })}
      </>,
    );
    expect(html).toContain("26");
    expect(eventsCol.key).toBe("total_events");
  });

  test("Session safety tier badges reserve Review candidate for secret candidates and show visible trigger text", () => {
    expect(
      rowTierBadge({
        event_family: "secret_exposure",
        exposure_tier: "compromise",
      }).label,
    ).toBe("Review candidate");
    expect(
      rowTierBadge({
        event_family: "tool_refusal",
        exposure_tier: "compromise",
      }).label,
    ).toBe("Guardrail");
    expect(
      rowTierBadge({
        event_family: "pii_exposure",
        exposure_tier: "compromise",
      }).label,
    ).toBe("PII / email");
    expect(
      rowTierBadge({
        event_family: "sensitive_access",
        exposure_tier: "compromise",
      }).label,
    ).toBe("Sensitive");
    expect(
      rowTierBadge({
        event_family: "secret_exposure",
        exposure_tier: "test_fixture_warning",
      }).label,
    ).toBe("Fixture warning");

    const triggerCol = SESSION_SAFETY_COLUMNS.find((c) => c.key === "kind")!;
    const html = renderToStaticMarkup(
      <>
        {triggerCol.render!({
          event_family: "tool_refusal",
          kind: "policy_blocked",
          exposure_tier: "compromise",
        })}
      </>,
    );
    expect(html).toContain("safety-trigger-label");
    expect(html).toContain("Policy refusal");
  });

  test("findTurnForTimestamp maps safety event timestamp to matching turn index", () => {
    const tasks = [
      { started: "2026-12-15 10:00:00" },
      { started: "2026-12-15 10:05:00" },
      { started: "2026-12-15 10:15:00" },
    ];
    expect(findTurnForTimestamp(tasks, "2026-12-15 10:07:30", null)).toBe(1);
    expect(findTurnForTimestamp(tasks, "2026-12-15 10:20:00", null)).toBe(2);
    expect(findTurnForTimestamp(tasks, "2026-12-15 09:50:00", null)).toBeNull();
  });

  test("formatUsageFooterSummary surfaces delegated subagent token split when present", () => {
    const text = formatUsageFooterSummary(
      [{ subagent_tokens: 900_000_000, subagent_sessions: 12 }],
      {
        hasUsageRows: true,
        usageOperations: 500,
        usageTotal: 1_800_000_000,
      } as never,
    );
    expect(text).toContain("12 delegated subagent sessions");
    expect(text).toContain("900M root + 900M subagent");
  });

  test("CopySessionCliButton emits positional diagnose session CLI syntax", () => {
    const html = renderToStaticMarkup(
      <CopySessionCliButton harness="claude-code" session="sess-123" />,
    );
    expect(html).toContain(
      "agent-introspection diagnose session claude-code sess-123",
    );
    expect(html).not.toContain("--harness");
    expect(html).not.toContain("--session");
  });

  test("HeroDelta shows compact baseline tag for fixed 14d vs 42d comparisons", () => {
    const html = renderToStaticMarkup(
      <HeroDelta
        current={5.6}
        prior={12.7}
        direction="lower"
        unit="pp"
        windowLabel="14d vs. prior 42d"
      />,
    );
    expect(html).toContain("hero-delta-win");
    expect(html).toContain("(14d vs 42d)");
  });

  test("Glossary Core concepts includes plain-English Safety vocabulary", () => {
    const safetyTerms = CORE_CONCEPTS.filter((c) => c.theme === "safety");
    expect(safetyTerms.length).toBeGreaterThanOrEqual(4);
  });

  test("Session safety table uses non-wrapping timestamp and File / target column instead of redacted snippet", () => {
    expect(
      SESSION_SAFETY_COLUMNS.some((c) => c.label === "File / target"),
    ).toBe(true);
    expect(
      SESSION_SAFETY_COLUMNS.some((c) => c.label === "Context (redacted)"),
    ).toBe(false);
    const timeCol = SESSION_SAFETY_COLUMNS.find((c) => c.key === "at")!;
    const timeHtml = renderToStaticMarkup(
      <>{timeCol.render!({ at: "2026-12-18 11:49:11" })}</>,
    );
    expect(timeHtml).toContain("ses-safety-time");

    expect(formatAffectedTarget({ targets: ["~/.ssh/config"] })).toEqual({
      display: "~/.ssh/config",
      full: "~/.ssh/config",
    });
    const longPath =
      "/workspace/packages/deep/nested/directory/secret-credentials.ts";
    const abbr = formatAffectedTarget({ targets: [longPath, "~/.env"] });
    expect(abbr.display).toBe("…/directory/secret-credentials.ts +1");
    expect(abbr.full).toBe(`${longPath}, ~/.env`);
    expect(formatAffectedTarget({ snippet: "raw snippet only" })).toEqual({
      display: "—",
      full: "",
    });
  });
});
