import { describe, expect, test } from "bun:test";
import { createApp } from "../server";
import type { Query } from "./clickhouse";
import { experimentalFeatures } from "./features";
import { END, HOST, registry, registryRows, START } from "./test-fixtures";
import type { Registry } from "../src/contracts";

const withOutcomes = (): Registry => {
  const reg = registry();
  return {
    ...reg,
    signals: [
      ...reg.signals,
      {
        ...reg.signals[0]!,
        signal: "intervene.post_recurrence",
        view: "interventions",
        view_title: "Findings and fixes",
        title: "Post-intervention recurrence",
        scope: "system",
      },
    ],
  };
};

const signalIds = (reg: Record<string, unknown>) =>
  (reg["signals"] as { signal: string }[]).map((entry) => entry.signal);

const read = (text: string | undefined) => () => text;

describe("experimental features", () => {
  test("each is off unless the config sets it to true", () => {
    const env = { AGENT_INTROSPECTION_CONFIG: "/config.toml" };
    expect(experimentalFeatures(env, read(undefined))).toEqual({
      intervention_outcomes: false,
    });
    expect(
      experimentalFeatures(env, read("[signoz]\nclickhouse_url = 'x'\n")),
    ).toEqual({ intervention_outcomes: false });
    expect(
      experimentalFeatures(
        env,
        read("[experimental]\nintervention_outcomes = true\n"),
      ),
    ).toEqual({ intervention_outcomes: true });
  });

  test("intervention outcomes stay off the registry and the view until the config turns them on", async () => {
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(withOutcomes(), sql);
    };
    const get = async (
      intervention_outcomes: boolean,
      path: string,
    ): Promise<Record<string, unknown>> => {
      const app = createApp({
        query,
        workflow: () => ({}),
        features: { intervention_outcomes },
      });
      const response = await app(
        new Request(`http://127.0.0.1:4173${path}`, { headers: HOST }),
      );
      return (await response.json()) as Record<string, unknown>;
    };
    const view = `/api/view?view=interventions&start=${START}&end=${END}&harness=`;
    const registryOff = await get(false, "/api/registry");
    expect(registryOff["features"]).toEqual({ intervention_outcomes: false });
    expect(signalIds(registryOff)).not.toContain("intervene.post_recurrence");
    expect(signalIds(await get(true, "/api/registry"))).toContain(
      "intervene.post_recurrence",
    );
    const off = (await get(false, view))["data"] as Record<string, unknown>;
    expect(Object.keys(off).toSorted()).toEqual([
      "findings",
      "kpis",
      "proposal_events",
      "proposals",
      "tiers",
    ]);
    expect(seen.some((sql) => sql.includes("AS failures_rate"))).toBe(false);
    const on = (await get(true, view))["data"] as Record<string, unknown>;
    expect(on["comparisons"]).toEqual([]);
    expect(on["baseline_daily"]).toBeDefined();
  });

  test("project buckets with spaces or Unicode bind verbatim; control characters are rejected", async () => {
    const bound: Record<string, string>[] = [];
    const query: Query = async (sql, params) => {
      if (params && sql.includes("{project_bucket:String}")) bound.push(params);
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}) });
    const get = (bucket: string) =>
      app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=verification&start=${START}&end=${END}&harness=&project_bucket=${encodeURIComponent(bucket)}`,
          { headers: HOST },
        ),
      );
    expect((await get("My Projekt ü")).status).toBe(200);
    expect(bound).not.toHaveLength(0);
    for (const params of bound)
      expect(params["project_bucket"]).toBe("My Projekt ü");
    expect((await get("bad\u0007bucket")).status).toBe(400);
  });

  test("Actions ignores bucket filters so telemetry and unbucketed workflow records share one scope", async () => {
    const bound: Record<string, string>[] = [];
    const query: Query = async (sql, params) => {
      if (params && sql.includes("AS failures_rate")) bound.push(params);
      return registryRows(withOutcomes(), sql);
    };
    const app = createApp({
      query,
      workflow: () => ({}),
      features: { intervention_outcomes: true },
    });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=interventions&start=${START}&end=${END}&harness=&project_bucket=repo-a&bucket_class=code_repo`,
        { headers: HOST },
      ),
    );
    expect(response.status).toBe(200);
    expect(bound).not.toHaveLength(0);
    for (const params of bound) {
      expect(params["project_bucket"]).toBe("");
      expect(params["bucket_class"]).toBe("");
    }
  });
});
