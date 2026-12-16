import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../components";
import type { Registry, SessionResponse } from "../contracts";
import { Models } from "./models";
import { dailyByHarness, Pipeline } from "./pipeline";
import { Session } from "./session";
import Verification from "./verification";

const registry = {
  signals: [
    {
      signal: "pipeline.parity",
      scope: "system",
      title: "Source parity",
      question: "Do facts match raw?",
      formula: "raw = facts",
    },
    {
      signal: "pipeline.recombination",
      scope: "system",
      title: "All = Σ harnesses",
      question: "Does All equal sum of harnesses?",
      formula: "all = sum(harnesses)",
    },
    {
      signal: "pipeline.jev_decisions",
      scope: "system",
      title: "Jev decisions",
      question: "How many prompts did Jev label, at what cost and latency?",
      formula: "prompt_labels decisions, 11 judgments, and failures",
    },
    {
      signal: "pipeline.sidecar_judges",
      scope: "system",
      title: "Sidecar LLM judges",
      question: "How often do sidecar judges fire?",
      formula: "sidecar_judges calls and fire rate",
    },
    {
      signal: "pipeline.host_parity",
      scope: "system",
      title: "Host attribution parity",
      question: "What share of tool calls carry host attribution?",
      formula: "with_host / calls",
    },
    {
      signal: "models.probes",
      scope: "harness",
      title: "Canary probes",
      question: "How do scheduled synthetic probes score?",
      formula: "passed / runs",
    },
  ],
  harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
  support: [],
  routes: [],
  strays: [],
  exclusions: [],
  hidden: [],
} as unknown as Registry;

const viewContext: ViewContextValue = {
  registry,
  contributions: {},
  filters: {
    start: "2026-09-21T00:00:00.000Z",
    end: "2026-09-28T00:00:00.000Z",
    harness: "claude-code",
    range: 7,
  },
  minRateN: 20,
  sessionHref: (harness, session) =>
    `/session?harness=${harness}&session=${session}`,
  viewHref: (id) => `/${id}`,
  navigate: () => {},
  errors: {},
};

const renderWith = (
  node: React.ReactNode,
  overrides: Partial<ViewContextValue> = {},
) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={{ ...viewContext, ...overrides }}>
      {node}
    </ViewContext.Provider>,
  );

describe("Session view", () => {
  test("renders Facts v2 task columns, multi-day timestamps, and zero clean_completion", () => {
    const response: SessionResponse = {
      harness: "claude-code",
      session: "s1",
      queriedAt: "2026-09-30T12:00:00Z",
      data: {
        head_counts: [{ tasks: 1, calls: 2, failed: 1, signals: 0 }],
        tasks: [
          {
            started: "2026-09-29 23:58:00.000",
            project_bucket: "agent-introspection",
            bucket_class: "code_repo",
            model: "claude-opus-4",
            effort: "high",
            task_type: "bugfix",
            duration_seconds: 95,
            verify_depth: "V_GREEN_FULL_GATE",
            behavioral_regime: "verified_clean_edit",
            outcome_state: "clean_accepted",
            is_structural_clean: 1,
            friction_target_next: "assistant",
            proactive_gap_next: 0,
            corrected_next: 1,
            correction_kind: "ignored_instruction",
            input_tokens: 120_000,
            output_tokens: 30_000,
            total_tokens: 150_000,
          },
        ],
        calls: [
          {
            at: "2026-09-29 23:59:58.123",
            tool: "bash",
            outcome: "failed",
            error_category: "test_or_lint",
            command: "pytest",
            exit_code: 1,
            failure_signature: "AssertionError",
            targets: "tests/test_app.py",
          },
          {
            at: "2026-09-30 00:01:02.456",
            tool: "bash",
            outcome: "succeeded",
            error_category: "",
            command: "pwd",
            exit_code: 0,
            failure_signature: "",
            targets: "",
          },
        ],
      },
    };
    const html = renderWith(
      <Session response={response} initialExpandedTurn={0} />,
    );
    const callsHtml = renderWith(
      <Session response={response} initialTab="calls" />,
    );
    expect(callsHtml).toContain("2026-09-29 23:59:58");
    expect(callsHtml).toContain("2026-09-30 00:01:02");
    expect(html).toContain("Turn 1");
    expect(html).toContain("agent-introspection");
    expect(html).toContain("Code repository");
    expect(html).toContain("High");
    expect(html).toContain("Bug fix");
    expect(html).toContain("Full gate green");
    expect(html).toContain("Verified clean edit");
    expect(html).toContain("Clean accepted");
    expect(html).toContain("Structural clean");
    expect(html).toContain("Assistant");
    expect(callsHtml).toContain("Shell bash");
    expect(callsHtml).toContain("Test or lint");
    expect(html).toContain("150K");
    expect(html).not.toContain("clean_completion");
    expect(html).not.toContain("quick_follow_up");
    expect(html).not.toContain(">verified_clean_edit<");
    expect(html).not.toContain(">clean_accepted<");
    expect(html).not.toContain(">test_or_lint<");
  });
});

describe("Pipeline view", () => {
  test("server-decorated loader status and errors show a compact disclosure without leaking raw exceptions", () => {
    const failingRow = {
      view: "sweep_logs",
      status: "Scheduled",
      status_label: "Memory limit exceeded",
      error_category: "memory_limit_exceeded",
      error_summary: "Memory limit exceeded",
      last_success: "2026-12-04 14:19:03",
      age_seconds: 1800,
      written_rows: 1200,
      stale: 1,
      refresh_error: 1,
      error_code: "241",
      memory_limit: "1.50 GiB",
      memory_request: "5.66 MiB",
      last_attempt: "2026-12-04 17:19:00",
      next_attempt: "2026-12-04 18:19:03",
      exception: "private fixture ".repeat(30_000),
    };
    const okRow = {
      view: "sweep_spans",
      status: "Scheduled",
      status_label: "OK",
      error_category: "ok",
      error_summary: "—",
      last_success: "2026-12-04 17:15:00",
      age_seconds: 240,
      written_rows: 4500,
      stale: 0,
      refresh_error: 0,
    };
    const html = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="loaders"
        data={{
          loaders: [failingRow, okRow],
          loader_exceptions: [failingRow],
          loader_summary: [{ ok: 1, total: 2, failing: 1 }],
        }}
      />,
    );
    expect(html).toContain(
      '<details class="loader-error"><summary>Memory limit exceeded</summary>',
    );
    for (const value of [
      failingRow.view,
      failingRow.status,
      failingRow.last_success,
      failingRow.last_attempt,
      failingRow.next_attempt,
      failingRow.error_code,
      failingRow.memory_limit,
      failingRow.memory_request,
      "sweep_spans",
      ">OK<",
    ]) {
      expect(html).toContain(value);
    }
    expect(html).not.toContain("private fixture");
  });

  test("dailyByHarness groups unresolved hook rows cleanly and unrouted table labels them", () => {
    const grouped = dailyByHarness([
      {
        day: "2026-09-27",
        harness: "claude-code",
        harness_key: "claude-code",
        harness_label: "Claude Code",
        n: 42,
      },
      {
        day: "2026-09-27",
        harness: "",
        harness_key: "unresolved",
        harness_label: "unresolved (Codex hook)",
        n: 7,
      },
    ]);
    expect(grouped.get("2026-09-27")).toEqual({
      day: "2026-09-27",
      "claude-code": 42,
      unresolved: 7,
    });
    const html = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="registry"
        data={{
          unrouted: [
            {
              harness: "claude-code",
              source: "logs",
              name: "tool.exec",
              n: 42,
            },
            {
              harness: "",
              source: "hooks",
              name: "PostToolUse",
              n: 7,
            },
          ],
        }}
      />,
      { filters: { ...viewContext.filters, harness: "" } },
    );
    expect(html).toContain("Unrouted rows");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Unresolved hook");
    expect(html).toContain("42");
    expect(html).toContain("7");
  });

  test("source parity shows cached and output token columns and recombination explains its scope", () => {
    const html = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="parity"
        data={{
          parity: [
            {
              harness: "claude-code",
              raw_operations: 10,
              fact_operations: 10,
              raw_input: 1000,
              fact_input: 1000,
              raw_cached: 400,
              fact_cached: 350,
              raw_output: 200,
              fact_output: 200,
              ok: 0,
            },
          ],
          recombination: [
            {
              check: "rollups",
              measure: "tasks",
              all: 50,
              sum_of_harnesses: 50,
              ok: true,
            },
          ],
        }}
      />,
    );
    for (const heading of [
      "Raw cached",
      "Fact cached",
      "Raw output",
      "Fact output",
    ]) {
      expect(html).toContain(heading);
    }
    expect(html).toContain("400");
    expect(html).toContain("350");
    expect(html).toContain("200");
    expect(html).toContain("Daily anchor rollups");
    expect(html).toContain("ignores the harness filter");
  });

  test("jev_decisions, all 11 jev_judgments, and jev_failures render cleanly without snake_case leaks", () => {
    const judgments = [
      ["task_type", "choice", "Task type"],
      ["sentiment", "choice", "Sentiment"],
      ["correction", "noul", "Correction"],
      ["correction_kind", "choice", "Correction kind"],
      ["proactive_gap", "noul", "Proactive gap"],
      ["handoff_any_fits", "noul", "Handoff fits"],
      ["handoff_intent", "choice", "Handoff intent"],
      ["prompt_specificity", "score", "Prompt specificity"],
      ["complexity", "score", "Complexity"],
      ["rework_severity", "score", "Rework severity"],
      ["friction_target", "choice", "Friction target"],
    ] as const;
    const html = renderWith(
      <Pipeline
        initialTab="jev"
        data={{
          jev_decisions: [
            {
              calls: 25,
              attempts: 29,
              retries: 4,
              retry_rate: 16.0,
              labelled: 21,
              failed: 4,
              cost_usd: 0.0152,
              timed: 25,
              p50_latency_ms: 380,
              p95_latency_ms: 1250,
              v2_rows: 20,
              v1_rows: 5,
              question_versions: 2,
            },
          ],
          jev_judgments: judgments.map(([judgment, primitive]) => ({
            judgment,
            primitive,
            cases: 21,
            attempts: 24,
            triggered_or_populated: 7,
            trigger_rate: 33.3,
            avg_confidence_or_score: 0.88,
            v2_cases: 20,
            failed_cases: 1,
          })),
          jev_failures: [
            {
              reason: "request_failed",
              status: "failed",
              failures: 3,
              attempts: 9,
              last_seen: "2026-09-27 11:45:00",
            },
            {
              reason: "unexpected_answers",
              status: "failed",
              failures: 1,
              attempts: 2,
              last_seen: "2026-09-27 11:50:00",
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Jev decisions");
    expect(html).toContain("<dt>Calls</dt><dd>25</dd>");
    expect(html).toContain("<dt>Attempts</dt><dd>29</dd>");
    expect(html).toContain("<dt>Retry rate</dt><dd>16.0%</dd>");
    expect(html).toContain("$0.02 USD");
    expect(html).toContain("380 ms");
    expect(html).toContain("1.25 s");
    expect(html).toContain("4 in scope");
    expect(html).toContain("80% modern (5 legacy)");
    expect(html).toContain("Choice");
    expect(html).toContain("Binary");
    expect(html).toContain("Score");
    expect(html).toContain("Request failed");
    expect(html).toContain("Unexpected answers");
    for (const [rawKey, , label] of judgments) {
      expect(html).toContain(label);
      expect(html).not.toContain(`>${rawKey}<`);
    }
    expect(html).not.toContain(">request_failed<");
    expect(html).not.toContain(">unexpected_answers<");
  });

  test("sidecar_judges, probe_runs, and host_parity render in Pipeline", () => {
    const htmlJudges = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="judges"
        data={{
          sidecar_judges: [
            {
              judge_kind: "policy_guard",
              calls: 40,
              fired: 6,
              fire_rate: 15.0,
              total_seconds: 18.4,
              cost_usd: 0.0825,
            },
          ],
          probe_runs: [
            {
              harness: "claude-code",
              model: "claude-opus-4",
              runs: 24,
              passed: 22,
              pass_rate: 91.7,
              avg_score: 0.94,
              last_run_at: "2026-09-27 12:00:00",
            },
          ],
        }}
      />,
    );
    const htmlParity = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="parity"
        data={{
          host_parity: [
            {
              harness: "",
              calls: 120,
              with_host: 114,
              fill_rate: 95.0,
              distinct_hosts: 2,
            },
            {
              harness: "claude-code",
              calls: 120,
              with_host: 114,
              fill_rate: 95.0,
              distinct_hosts: 2,
            },
          ],
          hook_otel_parity: [
            {
              harness: "",
              hook_sessions: 10,
              otel_sessions: 12,
              matched_sessions: 9,
              parity_rate: 69.2,
            },
          ],
          output_length_parity: [
            {
              harness: "",
              calls: 120,
              populated_calls: 96,
              null_calls: 24,
              null_rate: 20.0,
              truncated_calls: 6,
              truncation_rate: 6.25,
            },
          ],
        }}
      />,
    );
    const html = `${htmlJudges}${htmlParity}`;
    expect(html).toContain("Sidecar judges");
    expect(html).toContain("Policy guard");
    expect(html).toContain("15.0%");
    expect(html).toContain("18 s");
    expect(html).toContain("$0.08");
    expect(html).toContain("Canary probes");
    expect(html).toContain("claude-opus-4");
    expect(html).toContain("91.7%");
    expect(html).toContain("0.94");
    expect(html).toContain("Host parity");
    expect(html).toContain("Hook-OTel parity");
    expect(html).toContain("69.2%");
    expect(html).toContain("Output length parity");
    expect(html).toContain("20.0%");
    expect(html).toContain("All harnesses");
    expect(html).toContain("114");
    expect(html).toContain("120");
    expect(html).toContain("95.0%");
    expect(html).not.toContain(">policy_guard<");
  });
});

describe("Models view", () => {
  test("provider_latency respects server enough_* flags independently and dashes unqualified rates", () => {
    const latencyData = {
      provider_latency: [
        {
          model: "gpt-5.4",
          calls: 80,
          rated_calls: 80,
          error_rate: 1.25,
          disconnects: 1,
          mismatched_response_model: 2,
          p50: 4.2,
          p95: 14.1,
          ttft_p50: 1.1,
          ttft_p95: 2.8,
          output_rate: 47,
          output_rate_p50: 45,
          output_rate_p10: 22,
          tps_p50: 70,
          enough_calls: 1,
          enough_rate_calls: 1,
          enough_gen_calls: 1,
        },
        {
          model: "small-bucket",
          calls: 3,
          rated_calls: 3,
          error_rate: 0,
          disconnects: 0,
          mismatched_response_model: 0,
          p50: 2.0,
          p95: 3.0,
          ttft_p50: 0.5,
          ttft_p95: 0.9,
          output_rate: 99,
          output_rate_p50: 98,
          output_rate_p10: 97,
          tps_p50: 120,
          enough_calls: 0,
          enough_rate_calls: 0,
          enough_gen_calls: 0,
        },
        {
          model: "partial-qualified",
          calls: 10,
          rated_calls: 10,
          error_rate: 0,
          disconnects: 0,
          mismatched_response_model: 0,
          p50: 3.1,
          p95: 6.4,
          ttft_p50: 0.8,
          ttft_p95: 1.5,
          output_rate: 51,
          output_rate_p50: 52,
          output_rate_p10: 25,
          tps_p50: 88,
          enough_calls: 1,
          enough_rate_calls: 0,
          enough_gen_calls: 1,
        },
      ],
    };
    const ctx = { filters: { ...viewContext.filters, harness: "" as const } };
    const fullHtml = renderWith(
      <Models
        data={latencyData}
        initialTab="provider"
        initialExpandedModel="gpt-5.4"
      />,
      ctx,
    );
    const smallHtml = renderWith(
      <Models
        data={latencyData}
        initialTab="provider"
        initialExpandedModel="small-bucket"
      />,
      ctx,
    );
    const partialHtml = renderWith(
      <Models
        data={latencyData}
        initialTab="provider"
        initialExpandedModel="partial-qualified"
      />,
      ctx,
    );
    expect(fullHtml).toContain("gpt-5.4");
    expect(fullHtml).toContain("47 tok/s");
    expect(fullHtml).toContain("45 tok/s");
    expect(fullHtml).toContain("22 tok/s");
    expect(fullHtml).toContain("70 tok/s");
    expect(fullHtml).toContain("1.3%");
    expect(smallHtml).toContain("small-bucket");
    expect(smallHtml).not.toContain("99 tok/s");
    expect(smallHtml).not.toContain("98 tok/s");
    expect(smallHtml).not.toContain("97 tok/s");
    expect(smallHtml).not.toContain("120 tok/s");
    expect(partialHtml).toContain("partial-qualified");
    expect(partialHtml).toContain("51 tok/s");
    expect(partialHtml).toContain("88 tok/s");
    expect(partialHtml).not.toContain("52 tok/s");
    expect(partialHtml).not.toContain("25 tok/s");
  });

  test("renders delegation_summary and probe_summary tables with human bucket class labels", () => {
    const html = renderWith(
      <Models
        initialTab="orchestration"
        data={{
          delegation_summary: [
            {
              harness: "oh-my-pi",
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              sessions: 9,
              delegation_calls: 27,
              max_depth: 3,
              child_sessions: 14,
            },
          ],
          probe_summary: [
            {
              harness: "claude-code",
              model: "claude-opus-4",
              runs: 30,
              pass_rate: 93.3,
              avg_score: 0.91,
              proactive_pass_rate: 83.3,
              last_run_at: "2026-09-27T14:00:00Z",
            },
          ],
        }}
      />,
      { filters: { ...viewContext.filters, harness: "" } },
    );
    expect(html).toContain("Delegation topology");
    expect(html).toContain("agent-introspection");
    expect(html).toContain("Code repository");
    expect(html).toContain(">27<");
    expect(html).toContain(">14<");
    expect(html).toContain("Canary probes");
    expect(html).toContain("93.3%");
    expect(html).toContain("0.91");
    expect(html).toContain("83.3%");
    expect(html).not.toContain(">code_repo<");
  });
});

describe("Verification view", () => {
  const guardRegistry = {
    ...registry,
    signals: [
      {
        signal: "guard.policy_blocked",
        scope: "harness",
        view: "verification",
        title: "Policy refusals",
        question: "How often does policy block a tool call?",
        formula: "policy_blocked count",
      },
      {
        signal: "verification.hooks",
        scope: "harness",
        view: "verification",
        title: "Hook executions",
        question: "How often do lifecycle hooks block or fail?",
        formula: "hook_executions",
      },
      {
        signal: "guard.decisions",
        scope: "harness",
        view: "verification",
        title: "Approval decisions",
        question: "How often are tool calls approved or rejected?",
        formula: "decisions",
      },
    ],
    harnesses: [
      { harness: "oh-my-pi", label: "omp", enabled: 1 },
      { harness: "codex_cli_rs", label: "Codex CLI", enabled: 1 },
      { harness: "claude-code", label: "Claude Code", enabled: 1 },
    ],
    support: [
      {
        signal: "guard.policy_blocked",
        harness: "oh-my-pi",
        harness_label: "omp",
        route: "omp.execute_tool",
        alignment: "aligned",
        note: "jev-guard",
      },
      {
        signal: "guard.policy_blocked",
        harness: "codex_cli_rs",
        harness_label: "Codex CLI",
        route: "",
        alignment: "not applicable",
        note: "Codex has no jev-guard policy refusal status.",
      },
      {
        signal: "guard.policy_blocked",
        harness: "claude-code",
        harness_label: "Claude Code",
        route: "",
        alignment: "not applicable",
        note: "Claude Code has no jev-guard policy refusal status.",
      },
    ],
  } as unknown as Registry;

  test("renders guardrails hooks, policy denials, decisions, bypasses, kinds, and verify depth", () => {
    const payload = {
      verify_depth: [
        {
          verify_depth: "V_GREEN_FULL_GATE",
          edited_source_tasks: 18,
          share_rate: 75.0,
          corrected_den: 18,
          corrected_rate: 5.6,
          abandoned_red_verify: 0,
        },
        {
          verify_depth: "V_STALE",
          edited_source_tasks: 6,
          share_rate: 25.0,
          corrected_den: 6,
          corrected_rate: 33.3,
          abandoned_red_verify: 1,
        },
      ],
      verification_kinds: [
        {
          kind: "unit_test",
          harness: "claude-code",
          runs: 30,
          failed: 3,
          explicit: 30,
          failed_rate: 10.0,
          caught: 2,
          tasks: 20,
          last_seen: "2026-09-27 10:00:00",
        },
      ],
      hook_executions: [
        {
          harness: "oh-my-pi",
          hook_name: "jev-guard",
          hook_event: "PreToolUse",
          calls: 85,
          p50_duration_ms: 14,
          p95_duration_ms: 62,
          blocks: 4,
          errors: 1,
          cancels: 0,
          context_chars: 2400,
        },
      ],
      policy_denials: [
        {
          harness: "oh-my-pi",
          tool: "bash",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          denied: 7,
          tasks: 4,
          last_seen: "2026-09-27 10:00:00",
          total_rows: 1,
        },
      ],
      decisions: [
        {
          harness: "claude-code",
          decision: "user_denied",
          source: "interactive_prompt",
          n: 5,
        },
      ],
      bypass_calls: [
        {
          at: "2026-09-27 09:30:00",
          harness: "claude-code",
          session_id: "bypass-98765432",
          project_bucket: "agent-introspection",
          command: "git commit --no-verify",
          outcome: "succeeded",
        },
      ],
    };
    const ctx = {
      registry: guardRegistry,
      filters: { ...viewContext.filters, harness: "" as const },
    };
    const depthHtml = renderWith(
      <Verification data={payload} initialTab="depth" />,
      ctx,
    );
    const hooksHtml = renderWith(
      <Verification
        data={payload}
        initialTab="guardrails"
        initialSubTab="hooks"
      />,
      ctx,
    );
    const denialsHtml = renderWith(
      <Verification
        data={payload}
        initialTab="guardrails"
        initialSubTab="denials"
      />,
      ctx,
    );
    const decisionsHtml = renderWith(
      <Verification
        data={payload}
        initialTab="guardrails"
        initialSubTab="decisions"
      />,
      ctx,
    );
    const bypassHtml = renderWith(
      <Verification
        data={payload}
        initialTab="guardrails"
        initialSubTab="bypasses"
      />,
      ctx,
    );
    const kindsHtml = renderWith(
      <Verification
        data={payload}
        initialTab="guardrails"
        initialSubTab="kinds"
      />,
      ctx,
    );
    const html =
      depthHtml +
      hooksHtml +
      denialsHtml +
      decisionsHtml +
      bypassHtml +
      kindsHtml;
    expect(html).toContain("Full gate green");
    expect(html).toContain("Stale verification");
    expect(html).toContain("Unit tests");
    expect(html).toContain("Lifecycle hooks");
    expect(html).toContain("jev-guard");
    expect(html).toContain("Pre tool use");
    expect(html).toContain("Policy denials");
    expect(html).toContain("Shell bash");
    expect(html).toContain("Approval decisions");
    expect(html).toContain("User denied");
    expect(html).toContain("Interactive prompt");
    expect(html).toContain('aria-label="View session bypa…5432"');
    expect(html).toContain(">View<");
    expect(html).not.toContain(">V_GREEN_FULL_GATE<");
    expect(html).not.toContain(">V_STALE<");
    expect(html).not.toContain(">unit_test<");
    expect(html).not.toContain(">user_denied<");
    expect(html).not.toContain(">interactive_prompt<");
  });

  test("policy denials stay visible as not applicable when only Codex and Claude Code are enabled", () => {
    const codexClaudeRegistry = {
      ...guardRegistry,
      harnesses: [
        { harness: "oh-my-pi", label: "omp", enabled: 0 },
        { harness: "codex_cli_rs", label: "Codex CLI", enabled: 1 },
        { harness: "claude-code", label: "Claude Code", enabled: 1 },
      ],
    } as unknown as Registry;
    const html = renderWith(<Verification data={{}} initialTab="daily" />, {
      registry: codexClaudeRegistry,
      filters: { ...viewContext.filters, harness: "" },
    });
    expect(html).toContain("Policy denials");
    expect(html).toContain("Not applicable");
  });
});

describe("Daily chart subtitles", () => {
  test("every DailyChart panel across all 10 views declares UTC days", async () => {
    const files = (await readdir(import.meta.dir, { recursive: true })).filter(
      (name) => name.endsWith(".tsx") && !name.includes(".test."),
    );
    const panelWithDaily = /<Panel\b([\s\S]*?)<\/Panel>/g;
    let checked = 0;
    const viewsWithDaily = new Set<string>();
    for (const file of files) {
      const source = await Bun.file(join(import.meta.dir, file)).text();
      for (const match of source.matchAll(panelWithDaily)) {
        const body = match[1]!;
        if (!body.includes("<DailyChart")) continue;
        checked += 1;
        viewsWithDaily.add(file);
        expect(body).toContain("(UTC days)");
        expect(body).not.toContain("Europe/London");
      }
    }
    expect(viewsWithDaily.size).toBe(10);
    expect(checked).toBe(18);
  });
});

describe("Session pagination, Pipeline thresholds, and Coverage auto-expand", () => {
  test("Session renders Previous/Next pagination controls when total calls exceed initial page", () => {
    const calls = Array.from({ length: 100 }, (_, i) => ({
      at: `2026-09-29 10:00:${String(i % 60).padStart(2, "0")}`,
      tool: "bash",
      outcome: "succeeded",
      error_category: "",
      command: "pwd",
      exit_code: 0,
      failure_signature: "",
      targets: "",
    }));
    const html = renderWith(
      <Session
        initialTab="calls"
        response={{
          harness: "claude-code",
          session: "s-long",
          queriedAt: "2026-09-30T12:00:00Z",
          data: {
            head_counts: [{ tasks: 2, calls: 245, failed: 3, signals: 0 }],
            tasks: [],
            calls,
            signals: [],
          },
        }}
      />,
    );
    expect(html).toContain("Showing 1–100 of 245 tool calls");
    expect(html).toContain("← Previous");
    expect(html).toContain("Next →");
    expect(html).not.toContain("capped at");
  });

  test("Session outcome filter offers outcomes that only occur after the first page", () => {
    const calls = Array.from({ length: 100 }, (_, i) => ({
      at: `2026-09-29 10:00:${String(i % 60).padStart(2, "0")}`,
      tool: "bash",
      outcome: "succeeded",
    }));
    const html = renderWith(
      <Session
        initialTab="calls"
        response={{
          harness: "claude-code",
          session: "s-long",
          queriedAt: "2026-09-30T12:00:00Z",
          data: {
            head_counts: [{ tasks: 0, calls: 245, failed: 3, signals: 0 }],
            call_outcomes: [
              { outcome: "failed", n: 3 },
              { outcome: "succeeded", n: 242 },
            ],
            tasks: [],
            calls,
            signals: [],
          },
        }}
      />,
    );
    expect(html).toContain('<option value="failed">');
  });

  test("Session signal type filter populates from signal_types and falls back to signals", () => {
    const withFacet = renderWith(
      <Session
        initialTab="signals"
        response={{
          harness: "claude-code",
          session: "s-sig",
          queriedAt: "2026-09-30T12:00:00Z",
          data: {
            head_counts: [{ tasks: 1, calls: 0, failed: 0, signals: 3 }],
            signal_types: [
              { signal: "interrupt", n: 2 },
              { signal: "approval_denied", n: 1 },
            ],
            tasks: [],
            calls: [],
            signals: [],
          },
        }}
      />,
    );
    expect(withFacet).toContain('aria-label="Filter user signals by type"');
    expect(withFacet).toContain('<option value="interrupt">Interrupt</option>');
    expect(withFacet).toContain(
      '<option value="approval_denied">Approval denied</option>',
    );

    const fallback = renderWith(
      <Session
        initialTab="signals"
        response={{
          harness: "claude-code",
          session: "s-sig-fallback",
          queriedAt: "2026-09-30T12:00:00Z",
          data: {
            head_counts: [{ tasks: 0, calls: 0, failed: 0, signals: 1 }],
            tasks: [],
            calls: [],
            signals: [{ at: "2026-09-29 10:00:00", signal: "steer" }],
          },
        }}
      />,
    );
    expect(fallback).toContain('<option value="steer">Steer</option>');
  });

  test("Pipeline renders server verdict and explicit Fact lag and Host parity thresholds", () => {
    const html = renderWith(
      <Pipeline
        data={{
          verdict: [
            {
              tone: "episodic",
              mark: "!",
              label: "Degraded",
              headline:
                "Inspect 1 source with fact lag &gt; 1 h before trusting affected metrics.",
            },
          ],
          freshness: [
            {
              harness: "claude-code",
              source: "spans",
              facts_missing: 0,
              lag_seconds: 5400,
              lag_status: "warning",
              source_age_seconds: 120,
            },
          ],
          host_parity: [
            {
              harness: "claude-code",
              calls: 100,
              with_host: 80,
              fill_rate: 80,
              distinct_hosts: 1,
              parity_status: "warning",
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Degraded");
    expect(html).toContain("Healthy (&gt;= 95%)");
    expect(html).toContain("Degraded (50%–95%)");
    expect(html).toContain("Critical (&lt; 50%)");
    expect(html).toContain("pl-mark-warning");
  });

  test("Session live fallback shows historical horizon notice, Models isolates skipped provider_errors & cancelled latency, and Pipeline handles unrouted/spool/hook-otel honesty", () => {
    const historicalSession: SessionResponse = {
      harness: "claude-code",
      session: "hist-1",
      queriedAt: "2026-12-08T00:00:00Z",
      source: "live",
      predatesSnapshot: true,
      diagnosticsHorizonDays: 90,
      data: { tasks: [], calls: [], signals: [] },
    };
    const sessionHtml = renderWith(<Session response={historicalSession} />);
    expect(sessionHtml).toContain("Historical session beyond 90 days");
    expect(sessionHtml).not.toContain("usage without a task boundary");

    const recentLiveEmptySession: SessionResponse = {
      harness: "claude-code",
      session: "recent-empty-1",
      queriedAt: "2026-12-08T00:00:00Z",
      source: "live",
      diagnosticsHorizonDays: 90,
      data: { tasks: [], calls: [], signals: [] },
    };
    const recentEmptyHtml = renderWith(
      <Session response={recentLiveEmptySession} />,
    );
    expect(recentEmptyHtml).not.toContain("Historical session beyond 90 days");
    expect(recentEmptyHtml).toContain("No tasks in this session");

    const modelsPayload = {
      by_model_effort: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          effort: "high",
          service_tier: "standard",
          tasks: 25,
          structural_clean_rate: 90,
          errored_rate: 4,
          duration_per_task: 40,
          total_tokens: 1_000_000,
          tokens_per_task: 40_000,
          reasoning_tokens: 10_000,
          model_steps: 100,
        },
      ],
      provider_latency: [
        {
          model: "cancelled-only-model",
          calls: 5,
          rated_calls: 0,
          failed: 0,
          error_rate: null,
          ttft_p50: 2.0,
          ttft_p95: 18.4,
          enough_calls: 0,
        },
      ],
      provider_errors: [],
      delegation_summary: [
        {
          harness: "oh-my-pi",
          project_bucket: "repo-a",
          bucket_class: "code_repo",
          sessions: 3,
          delegation_calls: 6,
          max_depth: 2,
          child_sessions: 4,
        },
      ],
      probe_summary: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          runs: 10,
          completed_runs: 8,
          exec_errors: 2,
          pass_rate: 75,
          avg_score: 0.8,
          proactive_pass_rate: 62.5,
          last_run_at: "2026-12-07T00:00:00Z",
        },
      ],
    };
    const modelsCtx = {
      datasetStatus: { provider_errors: "skipped_historical" as const },
      filters: { ...viewContext.filters, harness: "" as const },
    };
    const modelsHtml =
      renderWith(
        <Models data={modelsPayload} initialTab="cohorts" />,
        modelsCtx,
      ) +
      renderWith(
        <Models
          data={modelsPayload}
          initialTab="provider"
          initialIncidentTab="errors"
        />,
        modelsCtx,
      ) +
      renderWith(
        <Models data={modelsPayload} initialTab="orchestration" />,
        modelsCtx,
      );
    expect(modelsHtml).toContain("claude-opus-4");
    expect(modelsHtml).toContain("repo-a");
    expect(modelsHtml).toContain("Unavailable beyond 90 days");
    expect(modelsHtml).toContain("2.0 s / 18 s");
    expect(modelsHtml).toContain("Unavailable (n=0)");
    expect(modelsHtml).not.toContain("0 / 5");
    expect(modelsHtml).toContain("8 / 10 (2 exec errors)");

    const pipelineRegistryHtml = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="registry"
        data={{
          unrouted: [],
          unrouted_summary: [{ names: 3, rows: 140 }],
        }}
      />,
      { filters: { ...viewContext.filters, harness: "" } },
    );
    const pipelineSpoolHtml = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="spools"
        data={{
          spool_status: [
            {
              host: "host-missing",
              state: "reporting",
              hooks_received: null,
              hooks_sent: null,
              delivery_gap: 0,
              age_seconds: 30,
            },
            {
              host: "host-lag",
              state: "reporting",
              hooks_received: 100,
              hooks_sent: 100,
              hooks_loaded: 60,
              delivery_gap: 0,
              age_seconds: 30,
            },
          ],
        }}
      />,
      { filters: { ...viewContext.filters, harness: "" } },
    );
    const pipelineParityHtml = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="parity"
        data={{
          hook_otel_parity: [
            {
              harness: "codex_exec",
              hook_sessions: 0,
              otel_sessions: 12,
              matched_sessions: 0,
              parity_rate: null,
              not_applicable: 1,
            },
          ],
        }}
      />,
      { filters: { ...viewContext.filters, harness: "" } },
    );
    const pipelineHtml = `${pipelineRegistryHtml}${pipelineSpoolHtml}${pipelineParityHtml}`;
    expect(pipelineHtml).toContain("140 unclaimed rows across 3 event names");
    expect(pipelineHtml).not.toContain("Every row is claimed");
    expect(pipelineHtml).toContain("Unknown");
    expect(pipelineHtml).toContain("Behind in facts store");
    expect(pipelineHtml).toContain("60 loaded");
    expect(pipelineHtml).toContain(">N/A<");
  });

  test("Session straddling the snapshot horizon discloses partial turn coverage and scopes turn numbering", () => {
    const straddlingSession: SessionResponse = {
      harness: "claude-code",
      session: "straddle-1",
      queriedAt: "2026-12-08T00:00:00Z",
      source: "live",
      predatesSnapshot: true,
      diagnosticsHorizonDays: 90,
      data: {
        tasks: [
          {
            task_id: "t-recent",
            started: "2026-12-01T10:00:00Z",
            outcome_state: "clean_accepted",
          },
        ],
        calls: [],
        signals: [],
      },
    };
    const html = renderWith(<Session response={straddlingSession} />);
    expect(html).toContain("Partial turn history");
    expect(html).toContain("Retained turn 1");
    expect(html).toContain("retained (last 90 days)");
    expect(html).not.toContain("Historical session beyond 90 days");

    const recentHtml = renderWith(
      <Session
        response={{
          ...straddlingSession,
          source: "snapshot",
          predatesSnapshot: undefined,
        }}
      />,
    );
    expect(recentHtml).not.toContain("Partial turn history");
    expect(recentHtml).not.toContain("Retained turn");
  });

  test("Round-2 Pipeline fixes: unrouted error guard, spool gap stage labels, unknown facts check, and Eligible column in Hook-OTel parity", () => {
    const pipelineR2Registry = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="registry"
        data={{
          unrouted: [],
          unrouted_summary: [{ names: 0, rows: 0 }],
        }}
      />,
      { errors: { unrouted: "query timeout" } },
    );
    const pipelineR2Spools = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="spools"
        data={{
          spool_status: [
            {
              host: "h-facts",
              state: "reporting",
              hooks_received: 100,
              hooks_sent: 100,
              hooks_loaded: 50,
              delivery_gap: 1,
              delivery_gap_stage: "facts_store",
              age_seconds: 10,
            },
            {
              host: "h-signoz",
              state: "reporting",
              hooks_received: 50,
              hooks_sent: 100,
              hooks_loaded: 50,
              delivery_gap: 1,
              delivery_gap_stage: "signoz",
              age_seconds: 10,
            },
            {
              host: "h-both",
              state: "reporting",
              hooks_received: 50,
              hooks_sent: 100,
              hooks_loaded: 20,
              delivery_gap: 1,
              delivery_gap_stage: "signoz_and_facts",
              age_seconds: 10,
            },
            {
              host: "h-unavail",
              state: "reporting",
              hooks_received: 100,
              hooks_sent: 100,
              hooks_loaded: null,
              delivery_gap: 0,
              delivery_gap_stage: "",
              age_seconds: 10,
            },
          ],
        }}
      />,
    );
    const pipelineR2Parity = renderWith(
      <Pipeline
        initialTab="lookup"
        initialLookupSubTab="parity"
        data={{
          hook_otel_parity: [
            {
              harness: "",
              hook_sessions: 10,
              otel_sessions: 25,
              eligible_sessions: 10,
              matched_sessions: 10,
              parity_rate: 100,
              parity_applicability: "applicable",
            },
          ],
        }}
      />,
    );
    const pipelineR2Html = `${pipelineR2Registry}${pipelineR2Spools}${pipelineR2Parity}`;
    expect(pipelineR2Html).toContain(
      "Unclaimed telemetry could not be loaded.",
    );
    expect(pipelineR2Html).not.toContain("Every row is claimed");
    expect(pipelineR2Html).toContain("Facts store load gap");
    expect(pipelineR2Html).toContain("Records lost after send");
    expect(pipelineR2Html).toContain("Lost after send &amp; facts gap");
    expect(pipelineR2Html).toContain("Unknown (facts check unavailable)");
    expect(pipelineR2Html).toContain(">Eligible<");
  });
});
