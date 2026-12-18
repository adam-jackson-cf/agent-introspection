/**
 * Harness binary discovery and version verification checks.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { spawnSync } from "node:child_process";
import { cliCommand } from "./doctor-harness-format";
import {
  check,
  errorTypeName,
  VERSION_TIMEOUT_SECONDS,
  type Check,
  type HarnessProbes,
  type VersionRunner,
} from "./doctor-harness-types";
import type { Profile } from "./profiles";

const VERSION_RE = /\d+(?:\.\d+)+/;

function runVersion(
  argv: readonly string[],
  timeoutSeconds: number,
): { readonly stdout: string; readonly stderr: string } {
  const [command, ...args] = argv;
  if (!command) throw new Error("empty version command");
  const completed = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Math.round(timeoutSeconds * 1000),
  });
  if (completed.error) throw completed.error;
  return {
    stdout: completed.stdout ?? "",
    stderr: completed.stderr ?? "",
  };
}

export function installedVersion(
  argv: readonly string[],
  run?: VersionRunner | null,
  timeoutSeconds = VERSION_TIMEOUT_SECONDS,
): string {
  const completed = run == null ? runVersion(argv, timeoutSeconds) : run(argv);
  const match =
    VERSION_RE.exec(completed.stdout) ?? VERSION_RE.exec(completed.stderr);
  return match ? match[0] : "";
}

function versionParts(version: string): number[] {
  return version.split(".").map((part) => Number.parseInt(part, 10));
}

function compareVersions(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return a.length - b.length;
}

function maxVersion(versions: readonly string[]): string {
  let best = versions[0] ?? "";
  for (const candidate of versions.slice(1)) {
    if (compareVersions(candidate, best) > 0) best = candidate;
  }
  return best;
}

function probeBinaryVersion(
  profile: Profile,
  found: string,
  probes: HarnessProbes,
): { readonly version: string; readonly failure: string } {
  try {
    return {
      version: probes.version([found, ...profile.versionArgs]),
      failure: "",
    };
  } catch (error) {
    return { version: "", failure: ` (${errorTypeName(error)})` };
  }
}

export function binaryCheck(
  profile: Profile,
  probes: HarnessProbes,
  configPath?: string | null,
): Check {
  const found = probes.which(profile.binary);
  if (found === null) {
    return check(
      "binary",
      "warn",
      `${profile.binary} is not on PATH`,
      `install ${profile.title}, or put ${profile.binary} on PATH`,
    );
  }
  const { version, failure } = probeBinaryVersion(profile, found, probes);
  const verified = maxVersion(profile.verifiedVersions);
  if (!version) {
    return check(
      "binary",
      "warn",
      `${profile.binary} printed no version${failure}`,
      `check that \`${profile.binary} ${profile.versionArgs.join(" ")}\` runs`,
    );
  }
  if (profile.verifiedVersions.includes(version)) {
    return check(
      "binary",
      "pass",
      `${profile.binary} ${version} (verified)`,
      "",
      { version },
    );
  }
  if (compareVersions(version, verified) > 0) {
    return check(
      "binary",
      "info",
      `${profile.binary} ${version} is newer than the verified ${verified}`,
      `run \`${cliCommand("doctor --drift", configPath)}\` to check its telemetry still matches the saved fingerprints`,
      { version },
    );
  }
  return check(
    "binary",
    "info",
    `${profile.binary} ${version} is not a verified version (${verified} is)`,
    `update ${profile.title} if its signals are missing`,
    { version },
  );
}
