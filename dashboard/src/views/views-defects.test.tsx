import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../components";
import type { Registry, SessionResponse } from "../contracts";
import Guardrails from "./Guardrails";
import Pipeline from "./Pipeline";
import Provider from "./Provider";
import Session from "./Session";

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
      signal: "labels.jev_usage",
      scope: "system",
      title: "Prompt labelling (Jev usage)",
      question: "How many prompts did Jev label, at what cost and latency?",
      formula: "prompt_labels usage and failures by reason",
    },
  ],
  harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
  support: [],
  routes: [],
  hidden: [],
  features: { intervention_outcomes: false },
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
  sessionHref: () => "",
  viewHref: () => "",
  navigate: () => {},
  errors: {},
};

describe("Session view", () => {
  test("tool-call timestamps keep the full date and time for multi-day sessions", () => {
    const response: SessionResponse = {
      harness: "claude-code",
      session: "s1",
      queriedAt: "2026-09-30T12:00:00Z",
      data: {
        head_counts: [{ tasks: 1, calls: 2, failed: 0, signals: 0 }],
        calls: [
          {
            at: "2026-09-29 23:59:58.123",
            tool: "bash",
            outcome: "succeeded",
            command: "ls",
            exit_code: 0,
            failure_signature: "",
            targets: "",
          },
          {
            at: "2026-09-30 00:01:02.456",
            tool: "bash",
            outcome: "succeeded",
            command: "pwd",
            exit_code: 0,
            failure_signature: "",
            targets: "",
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Session response={response} />
      </ViewContext.Provider>,
    );
    expect(html).toContain("2026-09-29 23:59:58");
    expect(html).toContain("2026-09-30 00:01:02");
  });
});

describe("Pipeline view", () => {
  test("loader errors show a compact disclosure and keep identifying cells", () => {
    const row = {
      view: "sweep_logs",
      status: "Scheduled",
      last_success: "2026-12-04 14:19:03",
      stale: 1,
      refresh_error: 1,
      error_code: "241",
      memory_limit: "1.50 GiB",
      memory_request: "5.66 MiB",
      last_attempt: "2026-12-04 17:19:00",
      next_attempt: "2026-12-04 18:19:03",
      exception: "private fixture ".repeat(30_000),
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Pipeline data={{ loaders: [row], loader_exceptions: [row] }} />
      </ViewContext.Provider>,
    );
    expect(html).toContain(
      '<details class="loader-error"><summary>Memory limit exceeded</summary>',
    );
    for (const value of [
      row.view,
      row.status,
      row.last_success,
      row.last_attempt,
      row.next_attempt,
      row.error_code,
      row.memory_limit,
      row.memory_request,
    ]) {
      expect(html).toContain(value);
    }
    expect(html).not.toContain("private fixture");
  });

  test("source parity shows cached and output token columns and recombination explains its scope", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Pipeline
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
            recombination: [],
          }}
        />
      </ViewContext.Provider>,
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
    expect(html).toContain("ignores the harness filter");
  });

  test("prompt labelling panel renders volume, cost, latency, and failures by reason code", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Pipeline
          data={{
            prompt_labels_usage: [
              {
                calls: 25,
                labelled: 21,
                failed: 4,
                cost_usd: 0.0152,
                timed: 25,
                p50_latency_ms: 380,
                p95_latency_ms: 1250,
              },
            ],
            prompt_labels_failures: [
              {
                reason: "request_failed",
                failures: 3,
                attempts: 9,
                last_seen: "2026-09-27 11:45:00",
              },
              {
                reason: "unexpected_answers",
                failures: 1,
                attempts: 2,
                last_seen: "2026-09-27 11:50:00",
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Prompt labelling (Jev usage)");
    expect(html).toContain("25 calls (21 labelled, 4 failed)");
    expect(html).toContain("$0.0152");
    expect(html).toContain("P50 380 ms");
    expect(html).toContain("P95 1.25 s");
    expect(html).toContain("request_failed");
    expect(html).toContain("unexpected_answers");
  });
});

describe("Provider view", () => {
  test("renders output-rate KPIs, by-model rate columns, and dash for buckets under 5 calls", () => {
    const providerRegistry = {
      ...registry,
      signals: [
        ...registry.signals,
        {
          signal: "provider.throughput",
          scope: "harness",
          view: "provider",
          title: "Output rate",
          question: "How fast are output tokens produced?",
          formula: "sum(output_tokens) / sum(duration_seconds)",
        },
        {
          signal: "provider.generation_rate",
          scope: "harness",
          view: "provider",
          title: "Generation rate",
          question: "Post-TTFT rate",
          formula: "output_tokens / (duration - ttft)",
        },
      ],
      harnesses: [
        { harness: "codex-app-server", label: "Codex app-server", enabled: 1 },
        { harness: "claude-code", label: "Claude Code", enabled: 1 },
      ],
    } as unknown as Registry;
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          registry: providerRegistry,
          filters: { ...viewContext.filters, harness: "" },
        }}
      >
        <Provider
          data={{
            kpi: [
              {
                harness: "",
                calls: 120,
                rated_calls: 120,
                failed: 0,
                error_rate: 0,
                cancelled: 0,
                unknown: 0,
              },
            ],
            throughput_kpi: [
              {
                calls: 100,
                rate_calls: 80,
                output_rate: 47.4,
                output_rate_p50: 44.2,
                output_rate_p10: 21.8,
                hour_calls: 3,
                hour_rate_calls: 2,
                hour_output_rate: 55,
                hour_output_rate_p50: 50,
                hour_output_rate_p10: 40,
                hour_label: "13:00–14:00 UTC",
              },
            ],
            throughput_daily: [
              {
                day: "2026-09-27",
                model: "gpt-5.4",
                calls: 50,
                rate_calls: 40,
                output_rate: 48,
              },
            ],
            latency: [
              {
                model: "gpt-5.4",
                calls: 80,
                p50: 4.2,
                p95: 14.1,
                ttft_p50: 1.1,
                ttft_p95: 2.8,
                timed_calls: 80,
                rate_calls: 60,
                output_rate: 47,
                output_rate_p50: 45,
                output_rate_p10: 22,
                gen_calls: 60,
                tps_p50: 70,
              },
              {
                model: "small-bucket",
                calls: 3,
                p50: 2.0,
                p95: 3.0,
                ttft_p50: 0.5,
                ttft_p95: 0.9,
                timed_calls: 3,
                rate_calls: 3,
                output_rate: 99,
                output_rate_p50: 99,
                output_rate_p10: 99,
                gen_calls: 3,
                tps_p50: 120,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Output rate (window)");
    expect(html).toContain("47 tok/s");
    expect(html).toContain("Output rate (last hour)");
    expect(html).toContain("Daily output rate by model");
    expect(html).toContain("Output rate (tok/s)");
    expect(html).toContain("Gen rate P50");
    expect(html).toContain("gpt-5.4");
    expect(html).toContain("small-bucket");
    expect(html).not.toContain(">99<");
  });

  test("bucket-filtered retries show unattributable measurements as unavailable, not zero", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          filters: {
            ...viewContext.filters,
            harness: "",
            project_bucket: "agent-introspection",
          },
        }}
      >
        <Provider
          data={{
            retries: [
              {
                harness: "codex",
                extra: null,
                steps: null,
                attempts: null,
                failed_attempts: 0,
                exhausted: 0,
              },
              {
                harness: "claude-code",
                extra: 7,
                steps: 0,
                attempts: 0,
                failed_attempts: null,
                exhausted: null,
              },
              {
                harness: "",
                extra: null,
                steps: null,
                attempts: null,
                failed_attempts: null,
                exhausted: null,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain(
      "sampling attempts not attributable to project buckets",
    );
    expect(html).toContain(
      "failed and exhausted attempts not attributable to project buckets",
    );
    expect(html).not.toContain("0 failed attempts");
    expect(html).not.toContain("0 sampling attempts");
    expect(html).toContain(">7<");
  });
});

describe("Guardrails view", () => {
  test("policy refusals show omp counts when omp is enabled and stay visible as not applicable for Codex and Claude Code", () => {
    const guardRegistry = {
      ...registry,
      signals: [
        {
          signal: "guard.policy_blocked",
          scope: "harness",
          view: "guardrails",
          title: "Policy refusals",
          question: "How often does policy block a tool call?",
          formula: "policy_blocked count",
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

    const ompHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          registry: guardRegistry,
          filters: { ...viewContext.filters, harness: "" },
        }}
      >
        <Guardrails
          data={{
            policy_refusals_kpi: [
              { harness: "", refused: 7, calls: 140, refused_rate: 5 },
            ],
            policy_refusals_daily: [
              {
                day: "2026-09-27",
                harness: "oh-my-pi",
                refused: 7,
                calls: 140,
              },
            ],
            policy_refusals_by_tool: [
              {
                harness: "oh-my-pi",
                tool: "bash",
                refused: 7,
                tasks: 4,
                last_seen: "2026-09-27 10:00:00",
                total_rows: 1,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(ompHtml).toContain("Policy refusals");
    expect(ompHtml).toContain("Policy-blocked tool calls");
    expect(ompHtml).toContain("5.00% of 140 omp tool calls");
    expect(ompHtml).toContain("bash");

    const codexClaudeRegistry = {
      ...guardRegistry,
      harnesses: [
        { harness: "oh-my-pi", label: "omp", enabled: 0 },
        { harness: "codex_cli_rs", label: "Codex CLI", enabled: 1 },
        { harness: "claude-code", label: "Claude Code", enabled: 1 },
      ],
    } as unknown as Registry;
    const ccHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          registry: codexClaudeRegistry,
          filters: { ...viewContext.filters, harness: "" },
        }}
      >
        <Guardrails data={{}} />
      </ViewContext.Provider>,
    );
    expect(ccHtml).toContain("Policy refusals");
    expect(ccHtml).toContain("Not applicable");
  });
});

describe("Daily chart subtitles", () => {
  test("every DailyChart panel across all views declares UTC days", async () => {
    const files = (await readdir(import.meta.dir)).filter(
      (name) => name.endsWith(".tsx") && !name.includes(".test."),
    );
    const panelWithDaily = /<Panel\b([\s\S]*?)<\/Panel>/g;
    let checked = 0;
    for (const file of files) {
      const source = await Bun.file(join(import.meta.dir, file)).text();
      for (const match of source.matchAll(panelWithDaily)) {
        const body = match[1]!;
        if (!body.includes("<DailyChart")) continue;
        checked += 1;
        expect(body).toContain("(UTC days)");
        expect(body).not.toContain("Europe/London");
      }
    }
    expect(checked).toBe(21);
  });
});
