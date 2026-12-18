import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  parseCommandSpec,
  runDifferentialSuite,
} from "../../migration/oracle-diff";
import { FactsError } from "../core/clickhouse";
import { ConfigurationError } from "../core/config";
import { EgressSanitizationError } from "../core/egress";
import {
  CliValidationError,
  EXIT_CONFIG,
  EXIT_CONFLICT,
  EXIT_FACTS,
  EXIT_INTERNAL,
  EXIT_USAGE,
  EXIT_VALIDATION,
  main,
  type MainOptions,
} from "./app";
import { buildCliBundle } from "./build";
import { parseCommandArgv } from "./setup";

function captureMain(argv: readonly string[], options: MainOptions = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return main(argv, {
    ...options,
    stdout: (line) => stdout.push(line),
    diagnostic: (line) => stderr.push(line),
  }).then((exitCode) => ({ exitCode, stdout, stderr }));
}

function makeErrnoError(message: string, code: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe("CLI app exit codes and checked commands", () => {
  test("maps success, help, usage, config, facts, validation, conflict, and internal errors", async () => {
    const ok = await captureMain(["probe", "list"]);
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(ok.stdout.join("\n"))).toMatchObject({ count: 5 });

    const help = await captureMain(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.join("\n")).toContain("usage: agent-introspection");

    const usage = await captureMain([]);
    expect(usage.exitCode).toBe(EXIT_USAGE);
    expect(usage.stderr.join("\n")).toContain("error:");

    const cfg = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new ConfigurationError("bad config");
        },
      },
    });
    expect(cfg.exitCode).toBe(EXIT_CONFIG);
    expect(cfg.stderr[0]).toBe("ConfigurationError: bad config");

    const factsErr = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new FactsError("clickhouse down");
        },
      },
    });
    expect(factsErr.exitCode).toBe(EXIT_FACTS);
    expect(factsErr.stderr[0]).toBe("FactsError: clickhouse down");

    const validation = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new CliValidationError("invalid flag");
        },
      },
    });
    expect(validation.exitCode).toBe(EXIT_VALIDATION);

    const perm = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw makeErrnoError("permission denied", "EACCES");
        },
      },
    });
    expect(perm.exitCode).toBe(EXIT_VALIDATION);

    const conflict = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new Error("dashboard unavailable");
        },
      },
    });
    expect(conflict.exitCode).toBe(EXIT_CONFLICT);

    const egressErr = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new EgressSanitizationError("canary failed");
        },
      },
    });
    expect(egressErr.exitCode).toBe(EXIT_INTERNAL);

    const osErr = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw makeErrnoError("file missing", "ENOENT");
        },
      },
    });
    expect(osErr.exitCode).toBe(EXIT_INTERNAL);
  });

  test("returns EXIT_FACTS when checked commands emit passed: false", async () => {
    const checkedInvocations: readonly (readonly [
      string,
      readonly string[],
    ])[] = [
      ["doctor", ["doctor"]],
      ["setup", ["setup", "--dry-run"]],
      ["facts", ["facts", "verify"]],
      ["relay", ["relay", "doctor"]],
    ];

    for (const [key, argv] of checkedInvocations) {
      const failed = await captureMain(argv, {
        handlers: { [key]: () => ({ passed: false, checks: [] }) },
      });
      expect(failed.exitCode).toBe(EXIT_FACTS);
      expect(JSON.parse(failed.stdout[0] ?? "")).toEqual({
        checks: [],
        passed: false,
      });

      const passed = await captureMain(argv, {
        handlers: { [key]: () => ({ passed: true, checks: [] }) },
      });
      expect(passed.exitCode).toBe(0);
    }

    const unchecked = await captureMain(["probe", "list"], {
      handlers: { probe: () => ({ passed: false }) },
    });
    expect(unchecked.exitCode).toBe(0);
  });

  test("redacts stderr errors and parses setup shell command arguments", async () => {
    const secretLeak = await captureMain(["probe", "list"], {
      handlers: {
        probe: () => {
          throw new CliValidationError("failed at /Users/alice/secret.toml");
        },
      },
    });
    expect(secretLeak.exitCode).toBe(EXIT_VALIDATION);
    expect(secretLeak.stderr[0]).toContain("~/secret.toml");
    expect(secretLeak.stderr[0]).not.toContain("/Users/alice");

    const diagnoseHelp = await captureMain(["diagnose", "--help"]);
    expect(diagnoseHelp.exitCode).toBe(0);
    expect(diagnoseHelp.stdout.join("\n")).toContain("extract");

    const diagnoseMissingRepo = await captureMain([
      "diagnose",
      "extract",
      "--offline",
      "--repo",
      "/nonexistent-repo-for-cli-test",
    ]);
    expect(diagnoseMissingRepo.exitCode).toBe(EXIT_VALIDATION);
    expect(diagnoseMissingRepo.stderr[0]).toContain("does not exist");

    expect(parseCommandArgv("op read 'op://vault/item/password'")).toEqual([
      "op",
      "read",
      "op://vault/item/password",
    ]);
    expect(
      parseCommandArgv('security find-generic-password -w "my key"'),
    ).toEqual(["security", "find-generic-password", "-w", "my key"]);
    expect(() => parseCommandArgv("   ")).toThrow();
  });
});

describe("Node >=18 single-file CLI bundle and 12-scenario oracle parity", () => {
  test("builds deterministic dist/agent-introspection.mjs and passes 12/12 oracle-diff scenarios", async () => {
    const built = await buildCliBundle();
    expect(existsSync(built.outFile)).toBe(true);
    expect(existsSync(built.shaFile)).toBe(true);
    expect(built.bytes).toBeGreaterThan(50_000);
    expect(built.assetCounts.sql).toBeGreaterThan(0);
    expect(built.assetCounts.profiles).toBeGreaterThan(0);
    expect(built.assetCounts.runtime).toBeGreaterThan(0);
    expect((statSync(built.outFile).mode & 0o111) !== 0).toBe(true);

    const verified = await buildCliBundle({ checkOnly: true });
    expect(verified.sha256).toBe(built.sha256);

    const fromTmp = Bun.spawnSync(["node", built.outFile, "probe", "list"], {
      cwd: process.env["TMPDIR"] ?? "/tmp",
    });
    expect(fromTmp.exitCode).toBe(0);
    expect(JSON.parse(fromTmp.stdout.toString())).toMatchObject({ count: 5 });

    const repoRoot = dirname(dirname(built.outFile));
    const oracleBin = join(repoRoot, ".venv", "bin", "agent-introspection");
    expect(existsSync(oracleBin)).toBe(true);

    const suite = runDifferentialSuite({
      oracle: parseCommandSpec(oracleBin),
      candidate: parseCommandSpec(`node ${built.outFile}`),
    });

    for (const scenario of suite.scenarios) {
      expect({
        id: scenario.id,
        passed: scenario.passed,
        diffs: scenario.diffs,
      }).toEqual({
        id: scenario.id,
        passed: true,
        diffs: [],
      });
    }
    expect(suite.total).toBe(12);
    expect(suite.passedCount).toBe(12);
    expect(suite.failedCount).toBe(0);
    expect(suite.passed).toBe(true);
  }, 60_000);
});
