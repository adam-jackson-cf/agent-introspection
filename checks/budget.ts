import { spawn, type ChildProcess } from "node:child_process";
import { constants as osConstants } from "node:os";

const POLL_INTERVAL_MS = 50;
const TERMINATION_GRACE_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function signalNumber(sig: NodeJS.Signals): number {
  return osConstants.signals[sig] ?? 15;
}

function groupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function killGroup(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pid, sig);
  } catch {
    // Process group already exited.
  }
}

async function terminateGroup(
  child: ChildProcess,
  exitPromise: Promise<number>,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const deadline = performance.now() + TERMINATION_GRACE_MS;
  killGroup(pid, "SIGTERM");
  while (performance.now() < deadline && groupExists(pid)) {
    await sleep(POLL_INTERVAL_MS);
  }
  if (groupExists(pid)) {
    killGroup(pid, "SIGKILL");
  }
  await exitPromise;
}

function formatSeconds(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : String(seconds);
}

interface WaitResult {
  readonly status: number;
  readonly timedOut: boolean;
  readonly terminated: boolean;
  readonly interrupted: boolean;
}

async function awaitChildWithBudget(
  child: ChildProcess,
  deadline: number,
  state: { terminating: boolean; interrupted: boolean },
): Promise<{ result: WaitResult; exitPromise: Promise<number> }> {
  const childState: { exitCode: number | null } = { exitCode: null };
  const exitPromise = new Promise<number>((resolve) => {
    child.once("exit", (code, sig) => {
      const resolved =
        code !== null ? code : sig !== null ? 128 + signalNumber(sig) : 1;
      childState.exitCode = resolved;
      resolve(resolved);
    });
    child.once("error", () => {
      childState.exitCode = 127;
      resolve(127);
    });
  });

  while (
    childState.exitCode === null &&
    !state.terminating &&
    !state.interrupted
  ) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await sleep(Math.min(remaining, POLL_INTERVAL_MS));
  }

  return {
    exitPromise,
    result: {
      status: childState.exitCode ?? 124,
      timedOut:
        childState.exitCode === null &&
        !state.terminating &&
        !state.interrupted,
      terminated: state.terminating,
      interrupted: state.interrupted,
    },
  };
}

export async function run(
  seconds: number,
  label: string,
  command: readonly string[],
): Promise<number> {
  const [executable, ...args] = command;
  if (!executable) {
    throw new Error("budget requires a command to execute");
  }
  const started = performance.now();
  const deadline = started + seconds * 1000;
  const state = { terminating: false, interrupted: false };
  const onTerm = (): void => {
    state.terminating = true;
  };
  const onInt = (): void => {
    state.interrupted = true;
  };
  process.on("SIGTERM", onTerm);
  process.on("SIGINT", onInt);

  let status = 1;
  try {
    const child = spawn(executable, args, {
      stdio: "inherit",
      detached: true,
    });
    const { result, exitPromise } = await awaitChildWithBudget(
      child,
      deadline,
      state,
    );
    if (result.terminated) {
      await terminateGroup(child, exitPromise);
      status = 128 + signalNumber("SIGTERM");
    } else if (result.interrupted) {
      if (child.pid !== undefined) killGroup(child.pid, "SIGKILL");
      await exitPromise;
      status = 130;
    } else if (result.timedOut) {
      console.error(
        `${label} exceeded its ${formatSeconds(seconds)}s wall-clock budget`,
      );
      if (child.pid !== undefined) killGroup(child.pid, "SIGKILL");
      await exitPromise;
      status = 124;
    } else {
      status = result.status;
    }
  } finally {
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
  }
  const elapsed = ((performance.now() - started) / 1000).toFixed(2);
  console.error(
    `${label} wall time: ${elapsed}s (budget ${formatSeconds(seconds)}s)`,
  );
  return status;
}

if (import.meta.main) {
  const [secondsArg, label, ...command] = process.argv.slice(2);
  if (!secondsArg || !label || command.length === 0) {
    console.error("Usage: bun checks/budget.ts <seconds> <label> <command...>");
    process.exit(2);
  }
  const seconds = Number(secondsArg);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.error(`Invalid budget seconds: ${secondsArg}`);
    process.exit(2);
  }
  process.exit(await run(seconds, label, command));
}
