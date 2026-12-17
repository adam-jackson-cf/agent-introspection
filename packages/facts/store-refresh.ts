/**
 * Materialized view refresh orchestration, retries, and loader sync helpers.
 *
 * Parity port of refresh helpers in `src/agent_introspection/facts/store.py`.
 */

import {
  FactsError,
  RefreshStillRunningError,
  StatementTimeoutError,
  type SqlRunner,
} from "../core/clickhouse";
import { DATABASE } from "./schema-constants";
import {
  REFRESH_RETRY_PAUSE_SECONDS,
  REFRESH_WAIT_BUDGET_SECONDS,
  refreshKnownNames,
  refreshPlan,
} from "./store-plan";

export type AsyncSleep = (seconds: number) => Promise<void>;

export const defaultSleep: AsyncSleep = (seconds) =>
  new Promise((resolve) => {
    setTimeout(resolve, seconds * 1000);
  });

const defaultMonotonic = (): number => performance.now() / 1000;

export interface RefreshViewOptions {
  readonly budget?: number | undefined;
  readonly clock?: (() => number) | undefined;
}

export type RefreshPlanEntry = readonly [string, string | readonly string[]];

export interface SyncOptions {
  readonly loaders?: readonly string[] | undefined;
  readonly sleep?: AsyncSleep | undefined;
}

export interface SyncResult {
  readonly synced: string[];
}

async function waitViewUntilDone(
  run: SqlRunner,
  name: string,
  budget: number,
  clock: () => number,
): Promise<void> {
  const target = `${DATABASE}.${name}`;
  const deadline = clock() + budget;
  while (true) {
    try {
      await run(`SYSTEM WAIT VIEW ${target}`);
      return;
    } catch (error) {
      if (!(error instanceof StatementTimeoutError)) throw error;
      if (clock() >= deadline) {
        throw new RefreshStillRunningError(
          `refresh of ${name} failed: still running after ${budget.toFixed(0)} s`,
        );
      }
    }
  }
}

export async function refreshView(
  run: SqlRunner,
  name: string,
  options: RefreshViewOptions = {},
): Promise<void> {
  const budget = options.budget ?? REFRESH_WAIT_BUDGET_SECONDS;
  const clock = options.clock ?? defaultMonotonic;
  const target = `${DATABASE}.${name}`;
  try {
    await run(`SYSTEM REFRESH VIEW ${target}`);
    await waitViewUntilDone(run, name, budget, clock);
  } catch (error) {
    if (error instanceof RefreshStillRunningError) throw error;
    if (error instanceof FactsError) {
      throw new FactsError(`refresh of ${name} failed: ${error.message}`);
    }
    throw error;
  }
}

export async function refreshWithRetry(
  run: SqlRunner,
  name: string,
  sleep: AsyncSleep = defaultSleep,
): Promise<void> {
  try {
    await refreshView(run, name);
  } catch (error) {
    if (error instanceof RefreshStillRunningError) throw error;
    if (!(error instanceof FactsError)) throw error;
    await sleep(REFRESH_RETRY_PAUSE_SECONDS);
    await refreshView(run, name);
  }
}

function normalizeDeps(
  upstreams: string | readonly string[],
): readonly string[] {
  if (typeof upstreams === "string") {
    return upstreams ? [upstreams] : [];
  }
  return upstreams;
}

export async function refreshAll(
  run: SqlRunner,
  plan: readonly RefreshPlanEntry[],
  sleep: AsyncSleep = defaultSleep,
): Promise<void> {
  const failures = new Map<string, string>();
  for (const [name, upstreams] of plan) {
    const failedDep = normalizeDeps(upstreams).find((dep) => failures.has(dep));
    if (failedDep !== undefined) {
      failures.set(name, `refresh of ${name} skipped: ${failedDep} failed`);
      continue;
    }
    try {
      await refreshWithRetry(run, name, sleep);
    } catch (error) {
      if (!(error instanceof FactsError)) throw error;
      failures.set(name, error.message);
    }
  }
  if (failures.size > 0) {
    throw new FactsError(Array.from(failures.values()).join("; "));
  }
}

export async function refreshSnapshots(
  run: SqlRunner,
  sleep: AsyncSleep = defaultSleep,
): Promise<void> {
  const snapshotSteps = refreshPlan().filter(([name]) =>
    name.startsWith("refresh_"),
  );
  await refreshAll(run, snapshotSteps, sleep);
}

export async function refreshNamed(
  run: SqlRunner,
  name: string,
  sleep: AsyncSleep = defaultSleep,
): Promise<{ readonly refreshed: string }> {
  const known = refreshKnownNames();
  if (!known.includes(name)) {
    throw new RangeError(
      `unknown refresher ${name}; known: ${known.join(", ")}`,
    );
  }
  await refreshWithRetry(run, name, sleep);
  return { refreshed: name };
}

/** Refresh a single named refresher or execute the full refresh plan. */
export async function refresh(
  run: SqlRunner,
  name?: string,
  sleep: AsyncSleep = defaultSleep,
): Promise<{ readonly refreshed: string | string[] }> {
  if (name !== undefined) {
    return refreshNamed(run, name, sleep);
  }
  const plan = refreshPlan();
  await refreshAll(run, plan, sleep);
  return { refreshed: plan.map(([stepName]) => stepName) };
}

/** Trigger an immediate loader sync (defaults to `load_hook_events`). */
export async function sync(
  run: SqlRunner,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const loaders = options.loaders ?? ["load_hook_events"];
  const sleep = options.sleep ?? defaultSleep;
  for (const loader of loaders) {
    await refreshNamed(run, loader, sleep);
  }
  return { synced: [...loaders] };
}
