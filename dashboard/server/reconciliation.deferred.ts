import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createApp } from "../server";
import type { Row } from "../src/contracts";
import {
  budgetedQuery,
  execClickhouse,
  seedReconciliationDatabase,
} from "./reconciliation-seed";

const firstVal = (
  body: Record<string, unknown>,
  key: string,
  col: string,
): number => Number(dataOf(body)[key]?.[0]?.[col] ?? 0);

const dataOf = (body: Record<string, unknown>): Record<string, Row[]> =>
  body["data"] as Record<string, Row[]>;

const sumCol = (rows: Row[] | undefined, col: string): number =>
  (rows ?? []).reduce((acc, row) => acc + Number(row[col] ?? 0), 0);

describe("T3 Algebraic Reconciliation Oracle, Memory Budget Gate & UX Journeys", () => {
  const fixedNow = new Date();
  let app: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    await seedReconciliationDatabase(fixedNow);
    app = createApp({
      query: budgetedQuery,
      now: () => fixedNow,
      port: 4173,
    });
  }, 180_000);

  afterAll(async () => {
    await execClickhouse("DROP DATABASE IF EXISTS introspection SYNC");
  });

  const rangeParams = (days: number): string => {
    const start = new Date(
      fixedNow.getTime() - days * 86_400_000,
    ).toISOString();
    return `start=${encodeURIComponent(start)}&end=${encodeURIComponent(fixedNow.toISOString())}`;
  };

  async function apiJson(path: string): Promise<Record<string, unknown>> {
    const res = await app(
      new Request(`http://127.0.0.1:4173${path}`, {
        headers: { host: "127.0.0.1:4173" },
      }),
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, `${path}: ${JSON.stringify(body)}`).toBe(200);
    return body;
  }

  test("intra-view conservation, cross-view equality, monotonicity, and filter sensitivity", async () => {
    const r14 = rangeParams(14);
    const r180 = rangeParams(180);
    const [ov14, ov180, ctx14, cost14, safInt, safAll] = await Promise.all([
      apiJson(`/api/view?view=overview&${r14}&bucket_class=code_generation`),
      apiJson(`/api/view?view=overview&${r180}&bucket_class=code_generation`),
      apiJson(`/api/view?view=context&${r14}&bucket_class=code_generation`),
      apiJson(`/api/view?view=cost&${r14}&bucket_class=code_generation`),
      apiJson(
        `/api/view?view=safety&${r14}&bucket_class=code_generation&hygiene=interactive`,
      ),
      apiJson(
        `/api/view?view=safety&${r14}&bucket_class=code_generation&hygiene=all`,
      ),
    ]);

    const ovDailyTasks = sumCol(dataOf(ov14)["daily"], "tasks");
    expect(sumCol(dataOf(ov14)["cost_by_work_type"], "tasks")).toBe(
      ovDailyTasks,
    );
    expect(sumCol(dataOf(ov14)["cost_drag"], "compactions")).toBe(
      firstVal(ctx14, "kpi", "total_compactions"),
    );
    expect(firstVal(ov14, "cost_drivers", "subagent_tokens")).toBe(
      firstVal(cost14, "kpi", "subagent_tokens"),
    );
    expect(sumCol(dataOf(ov180)["daily"], "tasks")).toBeGreaterThan(
      ovDailyTasks,
    );
    expect(firstVal(safInt, "summary", "flagged_sessions")).toBeLessThanOrEqual(
      firstVal(safInt, "summary", "sessions"),
    );
    expect(firstVal(safAll, "summary", "secret_exposures")).toBeGreaterThan(
      firstVal(safInt, "summary", "secret_exposures"),
    );
  }, 120_000);

  test("256 MiB ClickHouse memory & 10s latency gate across views, active single-bucket, pre-90d, and session edges", async () => {
    const r14 = rangeParams(14);
    const r180 = rangeParams(180);
    const preStart = new Date(fixedNow.getTime() - 120 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const preEnd = new Date(fixedNow.getTime() - 100 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const endpoints = [
      `/api/view?view=overview&${r14}&bucket_class=code_generation&window_mode=active&project_bucket=repo-alpha`,
      `/api/view?view=safety&${r180}&bucket_class=code_generation`,
      `/api/view?view=verification&start=${preStart}T00:00:00Z&end=${preEnd}T00:00:00Z&bucket_class=code_generation`,
      `/api/view?view=models&${r14}&bucket_class=code_generation`,
      `/api/view?view=tools&${r14}&bucket_class=code_generation`,
      `/api/view?view=friction&${r14}&bucket_class=code_generation&harness=codex_exec`,
      `/api/view?view=pipeline&${r14}`,
      "/api/session?harness=claude-code&session=nonexistent-session-999",
    ];
    for (const ep of endpoints) {
      const body = await apiJson(ep);
      if (ep.startsWith("/api/view")) expect(body["errors"]).toEqual({});
    }
    const preVerif = await apiJson(
      `/api/view?view=verification&start=${preStart}T00:00:00Z&end=${preEnd}T00:00:00Z&bucket_class=code_generation`,
    );
    expect((dataOf(preVerif)["by_project"] ?? []).length).toBeGreaterThan(0);

    const frozenStart = new Date(
      fixedNow.getTime() - 14 * 86_400_000,
    ).toISOString();
    const frozenEnd = fixedNow.toISOString();
    const p1 = await apiJson(
      `/api/view?view=pipeline&start=${frozenStart}&end=${frozenEnd}`,
    );
    const p2 = await apiJson(
      `/api/view?view=pipeline&start=${frozenStart}&end=${frozenEnd}`,
    );
    expect(dataOf(p1)["jev_judgments"]).toEqual(dataOf(p2)["jev_judgments"]);
  }, 120_000);

  test("UX Journey: Safety -> Flagged Session -> chronological paginated /api/session/safety & exposure_tier=all", async () => {
    const saf = await apiJson(
      `/api/view?view=safety&${rangeParams(14)}&bucket_class=code_generation&project_bucket=repo-alpha`,
    );
    const sessions = dataOf(saf)["sessions"] ?? [];
    expect(sessions.some((s) => s["session_id"] === "sess-alpha-1")).toBe(true);

    const p0 = await apiJson(
      "/api/session/safety?harness=claude-code&session=sess-alpha-1&exposure_tier=all&offset=0&limit=50",
    );
    const p1 = await apiJson(
      "/api/session/safety?harness=claude-code&session=sess-alpha-1&exposure_tier=all&offset=50&limit=50",
    );
    expect(p0["total"]).toBe(110);
    const details0 = ((p0["rows"] as Row[]) ?? []).map((r) =>
      String(r["detail"]),
    );
    const details1 = ((p1["rows"] as Row[]) ?? []).map((r) =>
      String(r["detail"]),
    );
    expect(details0).toHaveLength(50);
    expect(details1).toHaveLength(50);
    expect(new Set([...details0, ...details1]).size).toBe(100);
  }, 120_000);
});
