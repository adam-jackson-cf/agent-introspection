import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FactsError, verify, type SqlRunner } from "./store";

const CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE";
const SIGNOZ_STUB_PATH = resolve(
  import.meta.dir,
  "../../tests/sandbox/signoz-stub.sql",
);

function containerName(): string {
  const name = process.env[CONTAINER_SETTING];
  if (!name) {
    throw new Error(
      `${CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install, which starts one`,
    );
  }
  return name;
}

const dockerRunner: SqlRunner = async (sql: string): Promise<string> => {
  const proc = Bun.spawn(
    [
      "docker",
      "exec",
      "-i",
      containerName(),
      "clickhouse-client",
      "--multiquery",
    ],
    {
      stdin: new TextEncoder().encode(sql),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
  );
  const [out, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new FactsError(stderr.trim() || `clickhouse-client exited ${code}`);
  }
  return out;
};

describe("facts verify against a ClickHouse server", () => {
  test("installs full scratch DDL, detaches and re-attaches every object cleanly, and drops scratch DB", async () => {
    await dockerRunner(readFileSync(SIGNOZ_STUB_PATH, "utf8"));
    const result = await verify(dockerRunner);
    expect(result.passed).toBe(true);
    expect(result.statements).toBeGreaterThan(20);
    expect(result.reattached).toBeGreaterThan(50);

    const remaining = (
      await dockerRunner(
        `SELECT count() FROM system.databases WHERE name = '${result.database}'`,
      )
    ).trim();
    expect(remaining).toBe("0");
  }, 180_000);
});
