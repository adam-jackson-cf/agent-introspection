/**
 * Harness CLI invocation, git workspace setup, and subprocess executor for probes.
 *
 * Parity port of the process execution layer in
 * `src/agent_introspection/facts/probes.py`.
 */

import { spawnSync } from "node:child_process";

import { roundTo } from "./probe-fixtures-runner";
import {
  BinaryNotFoundError,
  HARNESSES,
  ProcessTimeoutError,
  parseStructuredTelemetry,
  type ExecutionStatus,
  type ExecutionTelemetry,
  type Executor,
  type ProcessResult,
  type ProcessRunner,
} from "./probes-telemetry";

export * from "./probes-telemetry";

const HARNESS_BINARIES: Readonly<Record<string, string>> = {
  "claude-code": "claude",
  codex_exec: "codex",
  "oh-my-pi": "omp",
};

const GIT_ENV_STRIP: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CEILING_DIRECTORIES",
  "GIT_PREFIX",
]);

const VERSION_TOKEN_RE = /\b\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9.-]+)?\b/;
const VERSION_TIMEOUT_SECONDS = 5.0;
const GIT_TIMEOUT_SECONDS = 30.0;
const DEFAULT_EXEC_TIMEOUT_SECONDS = 300.0;

function defaultRunProcess(
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  timeoutSeconds: number,
): ProcessResult {
  const [executable, ...args] = command;
  if (!executable) throw new Error("empty command");
  const res = spawnSync(executable, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Math.round(timeoutSeconds * 1000),
  });
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") throw new ProcessTimeoutError(res.error.message);
    if (code === "ENOENT") throw new BinaryNotFoundError(res.error.message);
    throw res.error;
  }
  return {
    returncode: res.status ?? 1,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
    stderr: typeof res.stderr === "string" ? res.stderr : "",
  };
}

/** Return an environment copy with inherited `GIT_*` variables removed. */
export function sanitizedEnv(
  base?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const source = base ?? process.env;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !GIT_ENV_STRIP.has(key)) {
      out[key] = value;
    }
  }
  return out;
}

/** Initialize a clean git repository inside a temporary probe workspace. */
export function initGitWorkspace(
  workspace: string,
  runProcess: ProcessRunner = defaultRunProcess,
  env?: Readonly<Record<string, string | undefined>>,
): void {
  const cleanEnv = sanitizedEnv(env);
  const commands: readonly (readonly string[])[] = [
    ["git", "init", "-q"],
    ["git", "config", "user.name", "probe-fixture"],
    ["git", "config", "user.email", "probe@localhost"],
    ["git", "add", "-A"],
    ["git", "commit", "-q", "-m", "initial fixture"],
  ];
  for (const command of commands) {
    const result = runProcess(
      command,
      workspace,
      cleanEnv,
      GIT_TIMEOUT_SECONDS,
    );
    if (result.returncode !== 0) {
      throw new Error(
        `git workspace setup failed on ${command.join(" ")} (exit ${result.returncode})`,
      );
    }
  }
}

function buildClaudeCommand(
  prompt: string,
  model: string,
  effort: string,
): string[] {
  const cmd = [
    "claude",
    "-p",
    prompt,
    "--output-format",
    "json",
    "--permission-mode",
    "bypassPermissions",
  ];
  if (model) cmd.push("--model", model);
  if (effort) cmd.push("--effort", effort);
  return cmd;
}

function buildCodexCommand(
  prompt: string,
  model: string,
  effort: string,
): string[] {
  const cmd = ["codex", "exec", "--json", "--full-auto"];
  if (model) cmd.push("-m", model);
  if (effort) cmd.push("-c", `model_reasoning_effort=${effort}`);
  cmd.push(prompt);
  return cmd;
}

function buildOmpCommand(
  prompt: string,
  model: string,
  effort: string,
): string[] {
  const cmd = ["omp", "-p", prompt, "--json"];
  if (model) cmd.push("--model", model);
  if (effort) cmd.push("--effort", effort);
  return cmd;
}

/** Build the CLI argv used to execute a probe under the requested harness. */
export function buildHarnessCommand(
  harness: string,
  prompt: string,
  model = "",
  effort = "",
): string[] {
  if (harness === "claude-code") {
    return buildClaudeCommand(prompt, model, effort);
  }
  if (harness === "codex_exec") {
    return buildCodexCommand(prompt, model, effort);
  }
  if (harness === "oh-my-pi") {
    return buildOmpCommand(prompt, model, effort);
  }
  throw new Error(
    `unknown harness '${harness}'; expected one of: ${HARNESSES.join(", ")}`,
  );
}

/** Probe the installed harness CLI for its semantic version token. */
export function detectHarnessVersion(
  harness: string,
  workspace: string,
  runProcess: ProcessRunner = defaultRunProcess,
  env?: Readonly<Record<string, string | undefined>>,
): string {
  const binary = HARNESS_BINARIES[harness];
  if (!binary) return "";
  let completed: ProcessResult;
  try {
    completed = runProcess(
      [binary, "--version"],
      workspace,
      sanitizedEnv(env),
      VERSION_TIMEOUT_SECONDS,
    );
  } catch {
    return "";
  }
  const text = (completed.stdout || completed.stderr || "").trim();
  if (!text) return "";
  const match = VERSION_TOKEN_RE.exec(text);
  if (match) return match[0].slice(0, 64);
  const firstLine = text.split(/\r?\n/)[0] ?? "";
  return firstLine.trim().slice(0, 64);
}

function errorCodeOf(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  return (err as { code?: string }).code;
}

function failedTelemetry(
  err: unknown,
  duration: number,
  version: string,
  model: string,
  effort: string,
): ExecutionTelemetry {
  const code = errorCodeOf(err);
  if (err instanceof ProcessTimeoutError || code === "ETIMEDOUT") {
    return {
      duration_seconds: duration,
      exit_code: -1,
      status: "timeout",
      harness_version: version,
      model,
      effort,
    };
  }
  const missing = err instanceof BinaryNotFoundError || code === "ENOENT";
  return {
    duration_seconds: duration,
    exit_code: 127,
    status: missing ? "missing_binary" : "exec_error",
    harness_version: version,
    model,
    effort,
  };
}

export interface SubprocessExecutorOptions {
  readonly runProcess?: ProcessRunner | undefined;
  readonly timeoutSeconds?: number | undefined;
  readonly clock?: (() => number) | undefined;
}

/** Create a live probe executor that initializes git and invokes a harness CLI. */
export function subprocessExecutor(
  options?: SubprocessExecutorOptions,
): Executor {
  const runProcess = options?.runProcess ?? defaultRunProcess;
  const timeoutSeconds =
    options?.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;
  const clock = options?.clock ?? (() => performance.now() / 1000);
  return (probe, workspace, harness, model, effort): ExecutionTelemetry => {
    const cleanEnv = sanitizedEnv();
    initGitWorkspace(workspace, runProcess, cleanEnv);
    const version = detectHarnessVersion(
      harness,
      workspace,
      runProcess,
      cleanEnv,
    );
    const command = buildHarnessCommand(harness, probe.prompt, model, effort);
    const started = clock();
    let completed: ProcessResult;
    try {
      completed = runProcess(command, workspace, cleanEnv, timeoutSeconds);
    } catch (err) {
      return failedTelemetry(
        err,
        Math.max(0.0, roundTo(clock() - started, 4)),
        version,
        model,
        effort,
      );
    }
    const elapsed = Math.max(0.0, roundTo(clock() - started, 4));
    const parsed = parseStructuredTelemetry(completed.stdout);
    const outTokens = parsed.output_tokens;
    const outputRate =
      outTokens !== null && elapsed > 0.0
        ? roundTo(outTokens / elapsed, 2)
        : null;
    const status: ExecutionStatus =
      completed.returncode === 0
        ? "completed"
        : completed.returncode === 127
          ? "missing_binary"
          : "exec_error";
    return {
      duration_seconds: elapsed,
      exit_code: completed.returncode,
      status,
      harness_version: version,
      model,
      response_model: parsed.response_model,
      effort,
      ttft_seconds: parsed.ttft_seconds,
      output_rate: outputRate,
      reasoning_tokens: parsed.reasoning_tokens,
      output_tokens: outTokens,
      model_steps: parsed.model_steps,
      tool_calls: parsed.tool_calls,
    };
  };
}
