import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import {
  splitDailyRateDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
import { viewQueriesFor } from "../../../server/views";
import { SafetyFlaggedSessionsTab } from "./flagged-sessions";
import { buildToolDrillFilter } from "./trigger-legend";

const FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const CTX: ViewContextValue = {
  registry: {
    signals: [],
    routes: [],
    support: [],
    exclusions: [],
    hidden: [],
    harnesses: [{ harness: "codex_exec", label: "Codex exec", enabled: 1 }],
    enabled_harnesses: ["codex_exec"],
  } as unknown as Registry,
  filters: FILTERS,
  contributions: {},
  errors: {},
  datasetStatus: {},
  minRateN: 20,
  sessionHref: (h, id) => `/session/${h}/${id}`,
  viewHref: () => "/safety",
  navigate: () => {},
};

describe("Tools daily deltas & Safety tool drill-down regressions", () => {
  test("tools.daily exports burst and recovery metrics and daily delta helpers treat missing fields as unavailable", () => {
    const toolsDailySql = viewQueriesFor("tools")["daily"] ?? "";
    expect(toolsDailySql).toContain("error_burst_tasks");
    expect(toolsDailySql).toContain("failure_recovery_seconds");

    const missingDaily: Row[] = [
      { day: "2026-12-01", tasks: 10 },
      { day: "2026-12-02", tasks: 12 },
      { day: "2026-12-03", tasks: 8 },
      { day: "2026-12-04", tasks: 10 },
    ];
    expect(
      splitDailyRateDelta(missingDaily, "error_burst_tasks", "tasks"),
    ).toEqual({ recent: null, prior: null });
    expect(
      splitDailyVolumeDelta(missingDaily, "failure_recovery_seconds"),
    ).toEqual({ recent: null, prior: null });

    const populatedDaily: Row[] = [
      {
        day: "2026-12-01",
        tasks: 10,
        error_burst_tasks: 1,
        failure_recovery_seconds: 10,
      },
      {
        day: "2026-12-02",
        tasks: 10,
        error_burst_tasks: 1,
        failure_recovery_seconds: 10,
      },
      {
        day: "2026-12-03",
        tasks: 10,
        error_burst_tasks: 3,
        failure_recovery_seconds: 30,
      },
      {
        day: "2026-12-04",
        tasks: 10,
        error_burst_tasks: 3,
        failure_recovery_seconds: 30,
      },
    ];
    expect(
      splitDailyRateDelta(populatedDaily, "error_burst_tasks", "tasks"),
    ).toEqual({ prior: 10, recent: 30 });
    expect(
      splitDailyVolumeDelta(populatedDaily, "failure_recovery_seconds"),
    ).toEqual({ prior: 10, recent: 30 });
  });

  test("Safety tool drill-down matches complete session tool_keys and distinguishes command_head", () => {
    const safetySessionsSql = viewQueriesFor("safety")["sessions"] ?? "";
    expect(safetySessionsSql).toContain("AS tool_keys");
    expect(safetySessionsSql).toContain("AS tool_labels");

    const sessions: Row[] = [
      {
        ts: "2026-12-09 10:00:00",
        harness: "codex",
        session_id: "sess-non-top-read",
        project_bucket: "repo-alpha",
        top_tool: "bash",
        tool_keys: ["bash\u001f", "read_file\u001f"],
        tool_labels: ["bash", "read_file"],
        total_events: 4,
        secret_exposures: 1,
        kinds: "aws_key",
      },
      {
        ts: "2026-12-09 11:00:00",
        harness: "codex",
        session_id: "sess-git-only",
        project_bucket: "repo-beta",
        top_tool: "exec_command · git",
        tool_keys: ["exec_command\u001fgit"],
        tool_labels: ["exec_command · git"],
        total_events: 2,
        secret_exposures: 1,
        kinds: "aws_key",
      },
      {
        ts: "2026-12-09 12:00:00",
        harness: "codex",
        session_id: "sess-cat-only",
        project_bucket: "repo-gamma",
        top_tool: "exec_command · cat",
        tool_keys: ["exec_command\u001fcat"],
        tool_labels: ["exec_command · cat"],
        total_events: 2,
        secret_exposures: 1,
        kinds: "aws_key",
      },
    ];

    const readFilter = buildToolDrillFilter({
      tool_name: "read_file",
      command_head: "",
      tool_label: "read_file",
    });
    const readHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <SafetyFlaggedSessionsTab
          sessions={sessions}
          initialFilter={readFilter}
          focusTrigger={1}
        />
      </ViewContext.Provider>,
    );
    expect(readHtml).toContain("safety-tool-chip");
    expect(readHtml).toContain("repo-alpha");
    expect(readHtml).not.toContain("repo-beta");
    expect(readHtml).toContain("1 of 3 sessions");

    const gitFilter = buildToolDrillFilter({
      tool_name: "exec_command",
      command_head: "git",
      tool_label: "exec_command · git",
    });
    const gitHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <SafetyFlaggedSessionsTab
          sessions={sessions}
          initialFilter={gitFilter}
          focusTrigger={2}
        />
      </ViewContext.Provider>,
    );
    expect(gitHtml).toContain("repo-beta");
    expect(gitHtml).not.toContain("repo-gamma");
    expect(gitHtml).toContain("exec_command · git");
  });
});
