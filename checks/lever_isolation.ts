import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isolatedEnvironment,
  runCommand,
  type CompletedProcess,
} from "./process";

export const LEVER_SCRIPT = "tests/sandbox/control.sh";
export const LEVER_COMMAND = ["bash", LEVER_SCRIPT, "lever"] as const;
export const LABEL = `${LEVER_SCRIPT}: lever isolation`;
export const DOCTOR_MARKER = "LEVER DOCTOR FAILED";
export const LEVER_TIMEOUT_SECONDS = 1500;
export const PS_TIMEOUT_SECONDS = 20;
export const CONNECT_TIMEOUT_MS = 1000;

export type CommandExecutor = (
  argv: readonly string[],
  cwd: string,
  timeoutSeconds: number,
  env?: Readonly<Record<string, string>>,
) => CompletedProcess;

export type PortProbe = (port: number) => Promise<boolean>;

export interface LeverCheckDeps {
  readonly runCmd?: CommandExecutor;
  readonly isListening?: PortProbe;
}

function launch(
  repo: string,
  work: string,
  extra: Readonly<Record<string, string>>,
  runCmd: CommandExecutor,
): { code: number; output: string } {
  const argv = [
    ...LEVER_COMMAND,
    "--data-dir",
    join(work, "data"),
    "--evidence-dir",
    join(work, "evidence"),
  ];
  const completed = runCmd(
    argv,
    repo,
    LEVER_TIMEOUT_SECONDS,
    isolatedEnvironment(extra),
  );
  if (completed.timedOut) {
    return { code: -1, output: `lever ran past ${LEVER_TIMEOUT_SECONDS}s` };
  }
  return {
    code: completed.returncode,
    output: completed.stdout + completed.stderr,
  };
}

function leftoverProcesses(
  repo: string,
  dataDir: string,
  runCmd: CommandExecutor,
): string[] {
  const listing = runCmd(
    ["ps", "-A", "-o", "pid=,command="],
    repo,
    PS_TIMEOUT_SECONDS,
  );
  return listing.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes(dataDir));
}

export function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (listening: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function isNonEmptyDir(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory() && readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

async function checkRunPorts(
  evidenceDir: string,
  code: number,
  probe: PortProbe,
): Promise<string[]> {
  const portsFile = join(evidenceDir, "ports");
  const hasPorts = existsSync(portsFile) && statSync(portsFile).isFile();
  if (code === 0 && !hasPorts) {
    return [`${LABEL}: evidence lacks ports; record every port used`];
  }
  if (!hasPorts) return [];
  const rawPorts = readFileSync(portsFile, "utf8")
    .split(/\s+/)
    .filter((item) => item.length > 0)
    .map((item) => Number.parseInt(item, 10))
    .filter((port) => Number.isFinite(port));
  const problems: string[] = [];
  for (const port of rawPorts) {
    if (await probe(port)) {
      problems.push(
        `${LABEL}: port ${port} still listens after cleanup; stop its process`,
      );
    }
  }
  return problems;
}

async function runProblems(
  repo: string,
  work: string,
  runCmd: CommandExecutor,
  probe: PortProbe,
): Promise<string[]> {
  const { code, output } = launch(repo, work, {}, runCmd);
  const evidence = join(work, "evidence");
  const data = join(work, "data");
  const problems: string[] = [];
  if (code !== 0) {
    const kind = output.includes(DOCTOR_MARKER)
      ? "doctor reported blocked infrastructure"
      : "lever failed";
    problems.push(`${LABEL}: ${kind} (exit ${code}); see ${evidence}`);
  }
  if (!isNonEmptyDir(evidence)) {
    problems.push(
      `${LABEL}: evidence directory is empty after cleanup; keep it`,
    );
  }
  if (existsSync(data)) {
    problems.push(
      `${LABEL}: data directory ${data} survives cleanup; delete it`,
    );
  }
  for (const line of leftoverProcesses(repo, data, runCmd)) {
    problems.push(
      `${LABEL}: process left running after cleanup: ${line}; stop it in cleanup`,
    );
  }
  problems.push(...(await checkRunPorts(evidence, code, probe)));
  return problems;
}

function doctorProblems(
  repo: string,
  work: string,
  runCmd: CommandExecutor,
): string[] {
  const { code, output } = launch(
    repo,
    work,
    { DOCKER_HOST: "unix:///nonexistent/docker.sock" },
    runCmd,
  );
  if (code !== 0 && output.includes(DOCTOR_MARKER)) return [];
  return [
    `${LABEL}: a failing doctor did not print '${DOCTOR_MARKER}' and exit nonzero (exit ${code}); print the marker when the lever's infrastructure is not ready`,
  ];
}

function printEvidence(evidenceDir: string): void {
  if (!existsSync(evidenceDir)) return;
  const logs = readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".log"))
    .toSorted();
  for (const name of logs) {
    const full = join(evidenceDir, name);
    console.error(`== ${full}`);
    console.error(readFileSync(full, "utf8"));
  }
}

export async function check(
  repo: string,
  deps: LeverCheckDeps = {},
): Promise<string[]> {
  const runCmd = deps.runCmd ?? runCommand;
  const probe = deps.isListening ?? isPortListening;
  const root = mkdtempSync(join(tmpdir(), "lever-isolation-"));
  console.error(`checks.lever_isolation: evidence under ${root}`);
  const doctorDir = join(root, "doctor");
  const runDir = join(root, "run");
  mkdirSync(doctorDir);
  mkdirSync(runDir);
  const problems = [
    ...doctorProblems(repo, doctorDir, runCmd),
    ...(await runProblems(repo, runDir, runCmd, probe)),
  ];
  if (problems.length > 0) {
    printEvidence(join(runDir, "evidence"));
  }
  return problems;
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  let repo = ".";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--repo" && i + 1 < argv.length) {
      repo = argv[i + 1]!;
      i += 1;
    } else if (arg.startsWith("--repo=")) {
      repo = arg.slice("--repo=".length);
    }
  }
  const problems = await check(repo);
  for (const problem of problems) {
    console.error(problem);
  }
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main());
}
