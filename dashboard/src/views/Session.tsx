import { useEffect, useMemo, useState } from "react";
import { DataTable, type Column } from "../charts";
import type { Row, SessionPageResponse, SessionResponse } from "../contracts";
import {
  CopyIdButton,
  HarnessName,
  HeadContext,
  KeyStrip,
  Panel,
  Section,
  ViewLink,
} from "../components";
import {
  bucketClassLabel,
  effortLabel,
  errorCategoryLabel,
  fmtCount,
  fmtFlag,
  fmtSeconds,
  fmtTokens,
  frictionTargetLabel,
  humanLabel,
  maybe,
  num,
  orDash,
  outcomeLabel,
  regimeLabel,
  sentenceCase,
  shortTime,
  shortUuid7,
  taskTypeLabel,
  toolNameLabel,
  verifyDepthLabel,
} from "../format";

const sessionRows = (data: SessionResponse["data"], key: string): Row[] =>
  data[key] ?? [];

const headOrRowCount = (
  head: Row | undefined,
  key: string,
  rows: Row[],
): number => num(head?.[key]) || rows.length;

const headCounts = (data: SessionResponse["data"]) => {
  const head = sessionRows(data, "head_counts")[0];
  return {
    taskTotal: headOrRowCount(head, "tasks", sessionRows(data, "tasks")),
    callTotal: headOrRowCount(head, "calls", sessionRows(data, "calls")),
    signalTotal: headOrRowCount(head, "signals", sessionRows(data, "signals")),
    failed: num(head?.["failed"]),
  };
};

type OutcomeVisual = {
  glyph: string;
  swatch: string;
};

const CRITICAL_OUTCOMES = new Set([
  "abandoned_red_verify",
  "errored",
  "ended_on_failed_tool",
  "corrected_frustrated",
  "interrupted",
]);

const AMBER_OUTCOMES = new Set(["steered", "corrected", "frustrated"]);

const HEALTHY_OUTCOMES = new Set(["clean_accepted", "accepted"]);

const OUTCOME_KEY_GLOSS: Record<string, string> = {
  clean_accepted: "ended accepted without rework",
  accepted: "ended accepted",
  steered: "user redirected mid-turn",
  corrected: "follow-up prompt corrected output",
  corrected_frustrated: "follow-up correction with frustration",
  abandoned_red_verify: "ended after failed verification",
  ended_on_failed_tool: "ended on a failed tool call",
  errored: "aborted on error",
  interrupted: "stopped by user",
  frustrated: "user signaled frustration",
  continued: "follow-up continued task",
  censored: "session ended before follow-up",
};

const outcomeVisual = (rawOutcome: unknown): OutcomeVisual => {
  const key = String(rawOutcome ?? "");
  if (CRITICAL_OUTCOMES.has(key)) {
    return {
      glyph: "■",
      swatch: "var(--color-status-stray-unexplained)",
    };
  }
  if (AMBER_OUTCOMES.has(key)) {
    return {
      glyph: "◐",
      swatch: "var(--color-status-stray-explained)",
    };
  }
  if (HEALTHY_OUTCOMES.has(key)) {
    return {
      glyph: "●",
      swatch: "var(--color-status-healthy)",
    };
  }
  return {
    glyph: "○",
    swatch: "var(--color-muted)",
  };
};

const formatTurnStarted = (value: unknown, multiDay: boolean): string => {
  const raw = String(value ?? "");
  if (raw === "") return "—";
  if (multiDay) return `${raw.slice(0, 19).replace("T", " ")} UTC`;
  return `${raw.slice(11, 19)} UTC`;
};

const TURN_DIAGNOSTICS_COLUMNS: Column[] = [
  {
    key: "turn_number",
    label: "Turn",
    numeric: true,
    render: (row) => fmtCount(num(row["turn_number"])),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key">{orDash(row["project_bucket"])}</span>
    ),
  },
  {
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "effort",
    label: "Effort",
    render: (row) => effortLabel(row["effort"]),
  },
  {
    key: "task_type",
    label: "Task type",
    render: (row) => taskTypeLabel(row["task_type"]),
  },
  {
    key: "behavioral_regime",
    label: "Regime",
    title:
      "Mutually exclusive workflow pattern for the turn (e.g. Verified clean edit, Cache cliff, Abandoned red verify)",
    render: (row) => regimeLabel(row["behavioral_regime"]),
  },
  {
    key: "friction_target_next",
    label: "Friction target",
    title:
      "Follow-up friction attribution: Assistant, Environment/tooling, External/user, None, or blank when no follow-up label applies",
    render: (row) => {
      const raw = String(row["friction_target_next"] ?? "").trim();
      return raw === "" ? "" : frictionTargetLabel(raw);
    },
  },
  {
    key: "total_tokens",
    label: "Tokens",
    numeric: true,
    title: "Total attributed model tokens (input + output) for the turn",
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "is_structural_clean",
    label: "Structural clean",
    title:
      "Outcome-free provenance and timing hygiene check (Yes = genuine interactive turn; ignores tool errors and verification outcomes)",
    render: (row) => fmtFlag(row["is_structural_clean"]),
  },
];

const USAGE_COLUMNS: Column[] = [
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "effort",
    label: "Effort",
    render: (row) => effortLabel(row["effort"]),
  },
  {
    key: "operations",
    label: "Usage events",
    numeric: true,
    render: (row) => fmtCount(num(row["operations"])),
  },
  {
    key: "input",
    label: "Input tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["input"])),
  },
  {
    key: "cached",
    label: "Cached input",
    numeric: true,
    render: (row) => fmtCount(num(row["cached"])),
  },
  {
    key: "output",
    label: "Output tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["output"])),
  },
  {
    key: "reasoning",
    label: "Reasoning tokens",
    numeric: true,
    render: (row) => fmtCount(maybe(row["reasoning"])),
  },
];

const MODEL_CALL_COLUMNS: Column[] = [
  {
    key: "outcome",
    label: "Outcome",
    render: (row) => sentenceCase(String(row["outcome"] ?? "")),
  },
  {
    key: "error_class",
    label: "Error",
    render: (row) => sentenceCase(String(row["error_class"] ?? "")),
  },
  {
    key: "n",
    label: "Calls",
    numeric: true,
    render: (row) => fmtCount(num(row["n"])),
  },
  {
    key: "ttft_p50",
    label: "Median time to first token",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["ttft_p50"])),
  },
  {
    key: "p50",
    label: "Median call duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p50"])),
  },
];

const TOOL_CALL_COLUMNS: Column[] = [
  {
    key: "at",
    label: "At (UTC)",
    render: (row) => String(row["at"] ?? "").slice(0, 19),
  },
  {
    key: "tool",
    label: "Tool",
    render: (row) => toolNameLabel(row["tool"]),
  },
  {
    key: "outcome",
    label: "Outcome",
    render: (row) => sentenceCase(String(row["outcome"] ?? "")),
  },
  {
    key: "error_category",
    label: "Error category",
    render: (row) => errorCategoryLabel(row["error_category"]),
  },
  {
    key: "command_head",
    label: "Command",
    render: (row) => String(row["command"] ?? "—"),
  },
  { key: "exit_code", label: "Exit", numeric: true },
  {
    key: "failure_signature",
    label: "Failure signature",
    render: (row) => String(row["failure_signature"] ?? "") || "—",
  },
  {
    key: "targets",
    label: "Targets",
    render: (row) => String(row["targets"] ?? "") || "—",
  },
];

const SIGNAL_COLUMNS: Column[] = [
  {
    key: "at",
    label: "At (UTC)",
    render: (row) => String(row["at"] ?? "").slice(0, 19),
  },
  {
    key: "signal",
    label: "Signal",
    render: (row) => humanLabel(row["signal"]),
  },
  {
    key: "detail",
    label: "Detail",
    render: (row) => humanLabel(row["detail"]),
  },
  {
    key: "source",
    label: "Source",
    render: (row) => sentenceCase(String(row["source"] ?? "")),
  },
  {
    key: "tool",
    label: "Tool",
    render: (row) => (row["tool"] ? toolNameLabel(row["tool"]) : "—"),
  },
];

const rowInTurnWindow = (
  timestamp: unknown,
  tasks: Row[],
  turnIndex: number,
): boolean => {
  const ts = String(timestamp ?? "").slice(0, 19);
  const start = String(tasks[turnIndex]?.["started"] ?? "").slice(0, 19);
  if (!ts || !start) return false;
  const nextStart = String(tasks[turnIndex + 1]?.["started"] ?? "").slice(
    0,
    19,
  );
  return ts >= start && (!nextStart || ts < nextStart);
};

const matchesSelectedTurn = (
  row: Row,
  idKey: "task_id" | "turn_id",
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (selectedTurn === null) return true;
  const task = tasks[selectedTurn];
  if (!task) return true;
  const selectedTaskId = String(task["task_id"] ?? "");
  const rowTaskId = String(row[idKey] ?? "");
  if (selectedTaskId && rowTaskId) return rowTaskId === selectedTaskId;
  return rowInTurnWindow(row["at"], tasks, selectedTurn);
};

const matchesCallFilters = (
  call: Row,
  outcomeFilter: string,
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (outcomeFilter && String(call["outcome"] ?? "") !== outcomeFilter) {
    return false;
  }
  return matchesSelectedTurn(call, "task_id", tasks, selectedTurn);
};

const signalTypeOf = (row: Row): string =>
  String(row["signal"] ?? row["signal_type"] ?? "");

const matchesSignalFilters = (
  sig: Row,
  signalTypeFilter: string,
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (signalTypeFilter && signalTypeOf(sig) !== signalTypeFilter) {
    return false;
  }
  return matchesSelectedTurn(sig, "turn_id", tasks, selectedTurn);
};

const turnDiagnosticsEmptyText = (
  historicalHorizonDays: number | null,
): string =>
  historicalHorizonDays !== null
    ? `Historical session beyond the ${historicalHorizonDays}-day diagnostics snapshot horizon — per-turn task diagnostics are unavailable.`
    : "No diagnostic turns in this session.";

function sessionTurnCoverage(
  response: SessionResponse,
  retainedTurns: number,
  taskTotal: number,
): {
  historicalHorizonDays: number | null;
  partialTurns: boolean;
  turnName: string;
  turnsLabel: string;
} {
  const historicalHorizonDays =
    response.predatesSnapshot === true
      ? (response.diagnosticsHorizonDays ?? 90)
      : null;
  const partialTurns = historicalHorizonDays !== null && retainedTurns > 0;
  return {
    historicalHorizonDays,
    partialTurns,
    turnName: partialTurns ? "Retained turn" : "Turn",
    turnsLabel: partialTurns
      ? `${fmtCount(taskTotal)} retained (last ${historicalHorizonDays} days)`
      : fmtCount(taskTotal),
  };
}

function TurnTrajectoryStrip({
  tasks,
  multiDay,
  selectedTurn,
  onSelectTurn,
  historicalHorizonDays = null,
  turnName,
}: {
  tasks: Row[];
  multiDay: boolean;
  selectedTurn: number | null;
  onSelectTurn: (turn: number | null) => void;
  historicalHorizonDays?: number | null;
  turnName: string;
}) {
  if (tasks.length === 0) {
    if (historicalHorizonDays !== null) {
      return (
        <div className="not-applicable" role="status">
          <b>Historical session beyond {historicalHorizonDays} days</b>
          <p>
            Per-turn task diagnostics are unavailable beyond the{" "}
            {historicalHorizonDays}-day diagnostics snapshot horizon; raw usage,
            model calls, tool calls, and signals remain available below.
          </p>
        </div>
      );
    }
    return (
      <p className="empty">
        No tasks in this session (usage without a task boundary, or a slash
        command).
      </p>
    );
  }
  return (
    <div className="turn-strip" role="group" aria-label="Ordered session turns">
      {tasks.map((task, idx) => {
        const vis = outcomeVisual(task["outcome_state"]);
        const isSelected = selectedTurn === idx;
        return (
          <div key={String(task["task_id"] ?? idx)} className="turn-node-wrap">
            <button
              type="button"
              className={`turn-node${isSelected ? " selected" : ""}`}
              aria-pressed={isSelected}
              onClick={() => onSelectTurn(isSelected ? null : idx)}
            >
              <span
                className="turn-node-title"
                style={{
                  paddingBottom: "4px",
                  borderBottom: "1px solid var(--color-rule)",
                }}
              >
                {turnName} {idx + 1}
              </span>
              <dl className="turn-node-dl">
                <dt>Started</dt>
                <dd>{formatTurnStarted(task["started"], multiDay)}</dd>
                <dt>Duration</dt>
                <dd>{fmtSeconds(maybe(task["duration_seconds"]))}</dd>
                <dt>Outcome</dt>
                <dd>
                  <span style={{ color: vis.swatch }} aria-hidden="true">
                    {vis.glyph}
                  </span>{" "}
                  {outcomeLabel(task["outcome_state"])}
                </dd>
                <dt>Verification</dt>
                <dd>{verifyDepthLabel(task["verify_depth"])}</dd>
                <dt>Tool calls</dt>
                <dd>{fmtCount(num(task["tool_calls"]))}</dd>
                <dt>Failed tool calls</dt>
                <dd>{fmtCount(num(task["failed_tool_calls"]))}</dd>
                <dt>Tokens</dt>
                <dd>{fmtTokens(maybe(task["total_tokens"]))}</dd>
              </dl>
            </button>
            {idx < tasks.length - 1 && (
              <span className="turn-arrow" aria-hidden="true">
                →
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

const SESSION_PAGE_SIZE = 100;

const turnTimeBounds = (
  tasks: Row[],
  selectedTurn: number | null,
): { taskId: string; afterTs: string; beforeTs: string } => {
  if (selectedTurn === null) return { taskId: "", afterTs: "", beforeTs: "" };
  const task = tasks[selectedTurn];
  if (!task) return { taskId: "", afterTs: "", beforeTs: "" };
  return {
    taskId: String(task["task_id"] ?? ""),
    afterTs: String(task["started"] ?? "").slice(0, 19),
    beforeTs: String(tasks[selectedTurn + 1]?.["started"] ?? "").slice(0, 19),
  };
};

interface PaginatedState {
  rows: Row[];
  total: number;
  offset: number;
  loading: boolean;
  error: string | null;
  setOffset: (next: number) => void;
}

function buildSessionPageUrl(
  kind: "calls" | "signals",
  args: {
    harness: string;
    session: string;
    offset: number;
    taskId: string;
    afterTs: string;
    beforeTs: string;
    outcome?: string;
    signalType?: string;
  },
): string {
  const query = new URLSearchParams({
    harness: args.harness,
    session: args.session,
    offset: String(args.offset),
    limit: String(SESSION_PAGE_SIZE),
  });
  if (args.taskId) {
    query.set(kind === "calls" ? "task_id" : "turn_id", args.taskId);
  }
  if (args.afterTs) query.set("after_ts", args.afterTs);
  if (args.beforeTs) query.set("before_ts", args.beforeTs);
  if (args.outcome) query.set("outcome", args.outcome);
  if (args.signalType) query.set("signal_type", args.signalType);
  return `/api/session/${kind}?${query.toString()}`;
}

function resolvePaginatedView(args: {
  needsServer: boolean;
  useInitial: boolean;
  initialRows: Row[];
  initialTotal: number;
  clientFiltered: Row[];
  serverData: { rows: Row[]; total: number } | null;
  offset: number;
  loading: boolean;
  error: string | null;
  setOffset: (next: number) => void;
}): PaginatedState {
  if (!args.needsServer) {
    return {
      rows: args.clientFiltered,
      total: args.clientFiltered.length,
      offset: 0,
      loading: false,
      error: null,
      setOffset: args.setOffset,
    };
  }
  if (args.useInitial) {
    return {
      rows: args.initialRows,
      total: args.initialTotal,
      offset: 0,
      loading: false,
      error: null,
      setOffset: args.setOffset,
    };
  }
  return {
    rows: args.serverData ? args.serverData.rows : args.initialRows,
    total: args.serverData ? args.serverData.total : args.initialTotal,
    offset: args.offset,
    loading: args.loading,
    error: args.error,
    setOffset: args.setOffset,
  };
}

function useSessionPage(args: {
  kind: "calls" | "signals";
  harness: string;
  session: string;
  initialRows: Row[];
  initialTotal: number;
  taskId: string;
  afterTs: string;
  beforeTs: string;
  outcome?: string;
  signalType?: string;
  clientFiltered: Row[];
}): PaginatedState {
  const {
    kind,
    harness,
    session,
    initialRows,
    initialTotal,
    taskId,
    afterTs,
    beforeTs,
    outcome = "",
    signalType = "",
    clientFiltered,
  } = args;
  const needsServer = initialTotal > initialRows.length;
  const [offset, setOffset] = useState(0);
  const [serverData, setServerData] = useState<{
    rows: Row[];
    total: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOffset(0);
  }, [harness, session, taskId, outcome, signalType]);

  const useInitial =
    !needsServer ||
    (offset === 0 && taskId === "" && outcome === "" && signalType === "");

  useEffect(() => {
    if (useInitial) {
      setServerData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const url = buildSessionPageUrl(kind, {
      harness,
      session,
      offset,
      taskId,
      afterTs,
      beforeTs,
      outcome,
      signalType,
    });
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as SessionPageResponse;
      })
      .then((payload) => {
        setServerData({ rows: payload.rows, total: payload.total });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load page");
        setLoading(false);
      });
    return () => controller.abort();
  }, [
    useInitial,
    kind,
    harness,
    session,
    offset,
    taskId,
    afterTs,
    beforeTs,
    outcome,
    signalType,
  ]);

  return resolvePaginatedView({
    needsServer,
    useInitial,
    initialRows,
    initialTotal,
    clientFiltered,
    serverData,
    offset,
    loading,
    error,
    setOffset,
  });
}

function PaginationBar({
  label,
  offset,
  pageLength,
  total,
  loading,
  error,
  onChangeOffset,
}: {
  label: string;
  offset: number;
  pageLength: number;
  total: number;
  loading: boolean;
  error: string | null;
  onChangeOffset: (next: number) => void;
}) {
  if (total <= SESSION_PAGE_SIZE && offset === 0 && !error) return null;
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + pageLength, total);
  const hasPrev = offset > 0;
  const hasNext = offset + SESSION_PAGE_SIZE < total;
  return (
    <div className="inline-controls" aria-label={`${label} pagination`}>
      <span className="scope">
        {loading
          ? `Loading ${label.toLowerCase()}…`
          : `Showing ${fmtCount(start)}–${fmtCount(end)} of ${fmtCount(total)} ${label.toLowerCase()}`}
      </span>
      <button
        type="button"
        className="refresh"
        disabled={!hasPrev || loading}
        onClick={() => onChangeOffset(Math.max(0, offset - SESSION_PAGE_SIZE))}
      >
        ← Previous
      </button>
      <button
        type="button"
        className="refresh"
        disabled={!hasNext || loading}
        onClick={() => onChangeOffset(offset + SESSION_PAGE_SIZE)}
      >
        Next →
      </button>
      {error && <span className="scope">Page load error: {error}</span>}
    </div>
  );
}

const formatFirstStarted = (tasks: Row[]): string =>
  tasks[0]?.["started"] ? `${shortTime(tasks[0]["started"])} UTC` : "—";

export function Session({ response }: { response: SessionResponse }) {
  const { data } = response;
  const tasks = sessionRows(data, "tasks");
  const calls = sessionRows(data, "calls");
  const signals = sessionRows(data, "signals");
  const { taskTotal, callTotal, signalTotal, failed } = headCounts(data);

  const [selectedTurn, setSelectedTurn] = useState<number | null>(null);
  const [callOutcomeFilter, setCallOutcomeFilter] = useState<string>("");
  const [signalTypeFilter, setSignalTypeFilter] = useState<string>("");

  const multiDay = useMemo(() => {
    const days = new Set(
      tasks
        .map((task) => String(task["started"] ?? "").slice(0, 10))
        .filter(Boolean),
    );
    return days.size > 1;
  }, [tasks]);

  const outcomeKeyItems = useMemo(() => {
    const seen = new Map<
      string,
      { glyph: string; swatch: string; label: string }
    >();
    for (const task of tasks) {
      const raw = String(task["outcome_state"] ?? "");
      if (!raw || seen.has(raw)) continue;
      const vis = outcomeVisual(raw);
      const gloss = OUTCOME_KEY_GLOSS[raw];
      const base = outcomeLabel(raw);
      seen.set(raw, {
        glyph: vis.glyph,
        swatch: vis.swatch,
        label: gloss ? `${base} (${gloss})` : base,
      });
    }
    return [...seen.values()];
  }, [tasks]);

  const diagnosticRows = useMemo(
    () =>
      tasks.map((task, idx) => ({
        ...task,
        turn_number: idx + 1,
      })),
    [tasks],
  );

  const filteredDiagnostics = useMemo(
    () =>
      selectedTurn === null
        ? diagnosticRows
        : diagnosticRows.filter((_, idx) => idx === selectedTurn),
    [diagnosticRows, selectedTurn],
  );

  const callOutcomes = useMemo(
    () =>
      sessionRows(data, "call_outcomes")
        .map((row) => String(row["outcome"] ?? ""))
        .filter((val) => val !== ""),
    [data],
  );

  const filteredCalls = useMemo(
    () =>
      calls.filter((call) =>
        matchesCallFilters(call, callOutcomeFilter, tasks, selectedTurn),
      ),
    [calls, callOutcomeFilter, selectedTurn, tasks],
  );

  const signalTypes = useMemo(() => {
    const fromFacet = sessionRows(data, "signal_types")
      .map(signalTypeOf)
      .filter((val) => val !== "");
    if (fromFacet.length > 0) return fromFacet;
    return [...new Set(signals.map(signalTypeOf).filter((val) => val !== ""))];
  }, [data, signals]);

  const filteredSignals = useMemo(
    () =>
      signals.filter((sig) =>
        matchesSignalFilters(sig, signalTypeFilter, tasks, selectedTurn),
      ),
    [signals, signalTypeFilter, selectedTurn, tasks],
  );

  const turnBounds = useMemo(
    () => turnTimeBounds(tasks, selectedTurn),
    [tasks, selectedTurn],
  );

  const callsPage = useSessionPage({
    kind: "calls",
    harness: response.harness,
    session: response.session,
    initialRows: calls,
    initialTotal: callTotal,
    taskId: turnBounds.taskId,
    afterTs: turnBounds.afterTs,
    beforeTs: turnBounds.beforeTs,
    outcome: callOutcomeFilter,
    clientFiltered: filteredCalls,
  });

  const signalsPage = useSessionPage({
    kind: "signals",
    harness: response.harness,
    session: response.session,
    initialRows: signals,
    initialTotal: signalTotal,
    taskId: turnBounds.taskId,
    afterTs: turnBounds.afterTs,
    beforeTs: turnBounds.beforeTs,
    signalType: signalTypeFilter,
    clientFiltered: filteredSignals,
  });

  const { historicalHorizonDays, partialTurns, turnName, turnsLabel } =
    sessionTurnCoverage(response, tasks.length, taskTotal);
  const firstStarted = formatFirstStarted(tasks);
  const turnSelectValue = selectedTurn === null ? "" : String(selectedTurn);
  const handleTurnSelect = (value: string) =>
    setSelectedTurn(value === "" ? null : Number(value));

  const toolCallsCountLabel =
    callsPage.total > SESSION_PAGE_SIZE
      ? `${fmtCount(callsPage.offset + 1)}–${fmtCount(Math.min(callsPage.offset + callsPage.rows.length, callsPage.total))} of ${fmtCount(callsPage.total)}`
      : null;
  const signalsCountLabel =
    signalsPage.total > SESSION_PAGE_SIZE
      ? `${fmtCount(signalsPage.offset + 1)}–${fmtCount(Math.min(signalsPage.offset + signalsPage.rows.length, signalsPage.total))} of ${fmtCount(signalsPage.total)}`
      : null;

  return (
    <>
      <HeadContext
        dataQ="Q29"
        rows={[
          { label: "Harness", value: <HarnessName value={response.harness} /> },
          {
            label: "Session",
            value: (
              <span className="session-link-wrap" data-kind="id">
                <code>{shortUuid7(response.session)}</code>
                <CopyIdButton value={response.session} />
              </span>
            ),
          },
          { label: "Started", value: firstStarted },
          { label: "Turns", value: turnsLabel },
          { label: "Tool calls", value: fmtCount(callTotal) },
          { label: "Failed tool calls", value: fmtCount(failed) },
          { label: "User signals", value: fmtCount(signalTotal) },
        ]}
      />

      <Section zone="lineage" dataQ="Q29" hideContributors>
        <Panel
          title="Turn trajectory"
          subtitle="Select any turn to filter details below · Verification shows highest check tier after final edit (independent of Outcome)"
          signals={[]}
          span={12}
          zone="lineage"
          dataQ="Q29"
          hideContributors
          infoExtra={
            <>
              <p>
                <strong>Outcome</strong> classifies how the user-prompt turn
                ended across user signals, tool states, and prompt labels.
              </p>
              <p>
                <strong>Verification</strong> shows the highest check tier
                reached after the final source edit (independent of terminal
                outcome, so a non-editing turn can be Clean accepted with No
                verification).
              </p>
              <p>
                <strong>Tokens</strong> is total attributed model tokens (input
                + output) for the turn. <strong>User signals</strong> count
                interrupts, steers, approvals, and sandbox events linked to
                turns.
              </p>
            </>
          }
        >
          <KeyStrip items={outcomeKeyItems} />
          {partialTurns && (
            <div className="not-applicable" role="status">
              <b>Partial turn history</b>
              <p>
                This session started before the {historicalHorizonDays}-day
                diagnostics snapshot horizon. Only turns inside the horizon are
                shown and numbered; usage, model calls, tool calls, and signals
                cover the full session.
              </p>
            </div>
          )}
          <TurnTrajectoryStrip
            tasks={tasks}
            multiDay={multiDay}
            selectedTurn={selectedTurn}
            onSelectTurn={setSelectedTurn}
            historicalHorizonDays={historicalHorizonDays}
            turnName={turnName}
          />
          {selectedTurn !== null && (
            <div className="inline-controls">
              <span className="scope">
                Filtering diagnostics, tool calls, and signals to {turnName}{" "}
                {selectedTurn + 1}
              </span>
              <button
                type="button"
                className="refresh"
                onClick={() => setSelectedTurn(null)}
              >
                Show all turns
              </button>
            </div>
          )}
        </Panel>
      </Section>

      <Section
        title="Turn and call details"
        zone="lookup"
        dataQ="Q29"
        hideContributors
      >
        <Panel
          title="Turn diagnostics"
          subtitle="Workflow pattern (Regime), follow-up friction attribution (blank if unlabelled), and outcome-free hygiene (Structural clean); Outcome and Verification are scored independently"
          signals={[]}
          span={12}
          zone="lookup"
          dataQ="Q29"
          hideContributors
          infoExtra={
            <>
              <p>
                <strong>Outcome vs. Regime</strong>: Outcome records how a turn
                ended (so a non-editing turn can be Clean accepted with No
                verification), while <strong>Regime</strong> classifies its
                mutually exclusive workflow pattern (such as Clean execution,
                Verified clean edit, High context or cache cliff, or Abandoned
                red verify).
              </p>
              <p>
                <strong>Friction target</strong> attributes follow-up friction
                (Assistant, Environment or tooling, External or user, None when
                explicitly evaluated with no friction, or blank when no
                follow-up label applies).
              </p>
              <p>
                <strong>Structural clean</strong> is an outcome-free provenance
                and timing hygiene check (Yes = genuine interactive turn rather
                than synthetic or automated noise; it intentionally ignores tool
                errors and verification outcomes).
              </p>
            </>
          }
        >
          <DataTable
            columns={TURN_DIAGNOSTICS_COLUMNS}
            rows={filteredDiagnostics}
            empty={turnDiagnosticsEmptyText(historicalHorizonDays)}
            label="Turn diagnostics"
          />
        </Panel>

        <Panel
          title="Session-level summaries"
          subtitle="Aggregated across the full session (not split by turn)"
          signals={[]}
          span={12}
          zone="lookup"
          dataQ="Q29"
          hideContributors
          infoExtra={
            <>
              <p>
                <strong>Usage tokens</strong>: Cached input is a subset of Input
                tokens; Reasoning tokens is a subset of Output tokens. Default
                effort means no explicit reasoning-effort tier was reported.
              </p>
              <p>
                <strong>Model call latencies</strong>: Median time to first
                token and Median call duration are 50th-percentile (P50) values
                across successful or errored model calls in each outcome row.
              </p>
            </>
          }
        >
          <p className="scope">
            Usage by model and effort (usage-event grain, separate from model
            calls)
          </p>
          <DataTable
            columns={USAGE_COLUMNS}
            rows={sessionRows(data, "usage")}
            empty="No model usage in this session."
            label="Usage by model and effort"
          />
          <p className="scope">
            Model calls by outcome (model-call grain; latencies are medians per
            outcome row)
          </p>
          <DataTable
            columns={MODEL_CALL_COLUMNS}
            rows={sessionRows(data, "model_calls")}
            empty="No model calls in this session."
            label="Model calls by outcome"
          />
        </Panel>

        <div style={{ gridColumn: "span 12" }} data-zone="lookup" data-q="Q29">
          <details className="l2-fold" data-q="Q29">
            <summary>
              <span>Tool calls</span>
              {toolCallsCountLabel && (
                <span className="fold-count">{toolCallsCountLabel}</span>
              )}
            </summary>
            <div className="l2-fold-body">
              <div className="inline-controls">
                <select
                  aria-label="Filter tool calls by turn"
                  value={turnSelectValue}
                  onChange={(event) => handleTurnSelect(event.target.value)}
                >
                  <option value="">All turns</option>
                  {tasks.map((_, idx) => (
                    <option key={idx} value={String(idx)}>
                      {turnName} {idx + 1}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter tool calls by outcome"
                  value={callOutcomeFilter}
                  onChange={(event) => setCallOutcomeFilter(event.target.value)}
                >
                  <option value="">All outcomes</option>
                  {callOutcomes.map((outcome) => (
                    <option key={outcome} value={outcome}>
                      {sentenceCase(outcome)}
                    </option>
                  ))}
                </select>
              </div>
              <PaginationBar
                label="Tool calls"
                offset={callsPage.offset}
                pageLength={callsPage.rows.length}
                total={callsPage.total}
                loading={callsPage.loading}
                error={callsPage.error}
                onChangeOffset={callsPage.setOffset}
              />
              <DataTable
                columns={TOOL_CALL_COLUMNS}
                rows={callsPage.rows}
                empty="No tool calls match the selected turn or outcome."
                label="Tool calls"
              />
              <PaginationBar
                label="Tool calls"
                offset={callsPage.offset}
                pageLength={callsPage.rows.length}
                total={callsPage.total}
                loading={callsPage.loading}
                error={callsPage.error}
                onChangeOffset={callsPage.setOffset}
              />
              <ViewLink view="tools">Open Tools</ViewLink>
            </div>
          </details>

          <details className="l2-fold" data-q="Q29">
            <summary>
              <span>User signals</span>
              {signalsCountLabel && (
                <span className="fold-count">{signalsCountLabel}</span>
              )}
            </summary>
            <div className="l2-fold-body">
              <div className="inline-controls">
                <select
                  aria-label="Filter user signals by turn"
                  value={turnSelectValue}
                  onChange={(event) => handleTurnSelect(event.target.value)}
                >
                  <option value="">All turns</option>
                  {tasks.map((_, idx) => (
                    <option key={idx} value={String(idx)}>
                      {turnName} {idx + 1}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter user signals by type"
                  value={signalTypeFilter}
                  onChange={(event) => setSignalTypeFilter(event.target.value)}
                >
                  <option value="">All signal types</option>
                  {signalTypes.map((sigType) => (
                    <option key={sigType} value={sigType}>
                      {humanLabel(sigType)}
                    </option>
                  ))}
                </select>
              </div>
              <PaginationBar
                label="User signals"
                offset={signalsPage.offset}
                pageLength={signalsPage.rows.length}
                total={signalsPage.total}
                loading={signalsPage.loading}
                error={signalsPage.error}
                onChangeOffset={signalsPage.setOffset}
              />
              <DataTable
                columns={SIGNAL_COLUMNS}
                rows={signalsPage.rows}
                empty="No interrupts, steers, approvals, or sandbox outcomes match the selected turn or type."
                label="User signals"
              />
            </div>
          </details>
        </div>
      </Section>
    </>
  );
}

export default Session;
