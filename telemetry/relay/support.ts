import { utimesSync } from "node:fs";
import * as net from "node:net";
import { runDoctor } from "./doctor";
import type { ReplayIntervalScheduler } from "./proxy";
import { getSpoolSummary, type FlushOutcome } from "./spool";

export { getSpoolSummary, runDoctor };

export const FIXED_TEST_EPOCH_MS = Date.UTC(2024, 0, 15, 12, 0, 0);

export function setFileMtimeMs(filePath: string, epochMs: number): void {
  const seconds = epochMs / 1000;
  utimesSync(filePath, seconds, seconds);
}

export interface DeterministicReplayHarness {
  readonly scheduleInterval: ReplayIntervalScheduler;
  readonly onReplay: (outcome: FlushOutcome) => void;
  getIntervalMs(): number | null;
  isStopped(): boolean;
  tick(): void;
  nextReplay(): Promise<FlushOutcome>;
}

export function createDeterministicReplayHarness(): DeterministicReplayHarness {
  let scheduledTick: (() => void) | null = null;
  let scheduledIntervalMs: number | null = null;
  let stopped = false;
  const completed: FlushOutcome[] = [];
  const waiters: Array<(outcome: FlushOutcome) => void> = [];

  return {
    scheduleInterval(tick, intervalMs) {
      scheduledTick = tick;
      scheduledIntervalMs = intervalMs;
      stopped = false;
      return () => {
        stopped = true;
      };
    },
    onReplay(outcome) {
      const waiter = waiters.shift();
      if (waiter) {
        waiter(outcome);
      } else {
        completed.push(outcome);
      }
    },
    getIntervalMs() {
      return scheduledIntervalMs;
    },
    isStopped() {
      return stopped;
    },
    tick() {
      if (!scheduledTick) {
        throw new Error("replay interval was not scheduled");
      }
      scheduledTick();
    },
    nextReplay() {
      const queued = completed.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise<FlushOutcome>((resolve) => {
        waiters.push(resolve);
      });
    },
  };
}

function waitForNextConnectionClose(server: net.Server): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => resolve();
    server.once("connection", (conn) => {
      conn.once("close", done);
    });
  });
}

export async function sendSocketEnvelopesAndWait(
  socketServer: net.Server,
  socketPath: string,
  envelopes: readonly Record<string, unknown>[],
): Promise<void> {
  const serverClosed = waitForNextConnectionClose(socketServer);
  await new Promise<void>((resolve, reject) => {
    const sock = net.createConnection(socketPath, () => {
      for (const env of envelopes) {
        sock.write(`${JSON.stringify(env)}\n`);
      }
      sock.end();
    });
    sock.once("close", () => resolve());
    sock.once("error", reject);
  });
  await serverClosed;
}
