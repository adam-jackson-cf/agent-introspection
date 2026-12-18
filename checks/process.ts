import { spawnSync } from "node:child_process";

export interface CompletedProcess {
  readonly returncode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export function isolatedEnvironment(
  extra?: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("GIT_")) {
      env[key] = value;
    }
  }
  if (extra) {
    Object.assign(env, extra);
  }
  return env;
}

export function runCommand(
  argv: readonly string[],
  cwd: string,
  timeoutSeconds: number,
  environment?: Readonly<Record<string, string>>,
  input?: string,
): CompletedProcess {
  const [command, ...args] = argv;
  if (!command) {
    throw new Error("runCommand requires a non-empty command");
  }
  const result = spawnSync(command, args, {
    cwd,
    env: environment ? { ...environment } : isolatedEnvironment(),
    encoding: "utf8",
    timeout: Math.max(1, Math.round(timeoutSeconds * 1000)),
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === "ETIMEDOUT";
  if (result.error && !timedOut) {
    throw result.error;
  }
  const returncode = timedOut ? -1 : result.status !== null ? result.status : 1;
  return {
    returncode,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut,
  };
}
