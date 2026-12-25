import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as clickhouseLocalSmoke from "./clickhouse_local_smoke";
import { DOCTOR_MARKER, type CommandExecutor } from "./lever_isolation";

export {
  clickhouseLocalSmoke,
  existsSync,
  join,
  readFileSync,
  resolve,
  rmSync,
  writeFileSync,
};

export interface ExpectedFormalSpec {
  readonly moduleName: string;
  readonly invariants: readonly string[];
}

export const EXPECTED_FORMAL_SPECS: Readonly<
  Record<string, ExpectedFormalSpec>
> = {
  "relay_spool_and_rollups.qnt": {
    moduleName: "relay_spool_and_rollups",
    invariants: [
      "noRawSecretOrPathEgress",
      "boundedSpoolCapacity",
      "noDoubleCountedRollups",
      "eventualDeliveryWhenHealthy",
    ],
  },
  "subagent_cost_conservation.qnt": {
    moduleName: "subagent_cost_conservation",
    invariants: [
      "exactCostConservation",
      "noChildCountDoubleCount",
      "validBucketInheritance",
      "acyclicParentChain",
    ],
  },
  "land_gate_trunk_queue.qnt": {
    moduleName: "land_gate_trunk_queue",
    invariants: [
      "onlyQualifiedHeadMerges",
      "noTransientCachePoisoning",
      "noStuckIntegratingJob",
      "cancelledJobNeverMerges",
    ],
  },
};

const FORMAL_REPO_PATH_RE =
  /`((?:packages|telemetry|dashboard|checks)\/[A-Za-z0-9._/-]+\.(?:ts|sql|toml|sh))`/g;
const LEGACY_PYTHON_SPEC_RE =
  /\bsrc\/agent_introspection\/|\b[A-Za-z0-9_-]+\.py\b/;

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkOneFormalSpec(
  specsDir: string,
  readme: string,
  filename: string,
  spec: ExpectedFormalSpec,
): string[] {
  const specPath = join(specsDir, filename);
  if (!existsSync(specPath) || !statSync(specPath).isFile()) {
    return [`Missing Quint spec: ${filename}`];
  }
  const content = readFileSync(specPath, "utf8");
  const issues: string[] = [];
  if (LEGACY_PYTHON_SPEC_RE.test(content)) {
    issues.push(`${filename} contains legacy Python reference`);
  }
  const checks: readonly [RegExp, string][] = [
    [
      new RegExp(`^\\s*module\\s+${escapeRe(spec.moduleName)}\\s*\\{`, "m"),
      `${filename} must declare module ${spec.moduleName}`,
    ],
    [/^\s*action\s+init\b/m, `${filename} must declare action init`],
    [/^\s*action\s+step\b/m, `${filename} must declare action step`],
  ];
  for (const [pattern, msg] of checks) {
    if (!pattern.test(content)) issues.push(msg);
  }
  if (!readme.includes(filename)) {
    issues.push(`specs/README.md must document ${filename}`);
  }
  for (const inv of spec.invariants) {
    if (
      !new RegExp(`^\\s*val\\s+${escapeRe(inv)}\\s*:\\s*bool\\b`, "m").test(
        content,
      )
    ) {
      issues.push(`${filename} must declare val ${inv}: bool`);
    }
    if (!readme.includes(inv)) {
      issues.push(`specs/README.md must document invariant ${inv}`);
    }
  }
  return issues;
}

const EXPECTED_TLA_TS_SPECS: Readonly<Record<string, readonly string[]>> = {
  "exposure_tier.tla.ts": ["sensitiveNeverDowngraded", "validTier"],
  "ttl_cache.tla.ts": ["boundedSize", "oldestTimestampFirst", "coherentIndex"],
};

function checkTlaTsSpecs(specsDir: string, readme: string): string[] {
  const issues: string[] = [];
  for (const [filename, invariants] of Object.entries(EXPECTED_TLA_TS_SPECS)) {
    const specPath = join(specsDir, filename);
    if (!existsSync(specPath) || !statSync(specPath).isFile()) {
      issues.push(`Missing TLA-ts spec: ${filename}`);
      continue;
    }
    const content = readFileSync(specPath, "utf8");
    if (!readme.includes(filename)) {
      issues.push(`specs/README.md must document ${filename}`);
    }
    for (const inv of invariants) {
      if (
        !new RegExp(`export\\s+(?:const|function)\\s+${escapeRe(inv)}\\b`).test(
          content,
        )
      ) {
        issues.push(`${filename} must export invariant ${inv}`);
      }
      if (!readme.includes(inv)) {
        issues.push(`specs/README.md must document invariant ${inv}`);
      }
    }
  }
  return issues;
}

function checkMappedRepoPaths(repoRoot: string, readme: string): string[] {
  const issues: string[] = [];
  for (const match of readme.matchAll(FORMAL_REPO_PATH_RE)) {
    const relPath = match[1];
    if (relPath && !existsSync(join(repoRoot, relPath))) {
      issues.push(`specs/README.md maps missing file: ${relPath}`);
    }
  }
  return issues;
}

export function checkFormalSpecs(repoRoot: string): string[] {
  const specsDir = join(repoRoot, "specs");
  const readmePath = join(specsDir, "README.md");
  if (!existsSync(specsDir) || !statSync(specsDir).isDirectory()) {
    return ["Missing specs directory"];
  }
  if (!existsSync(readmePath) || !statSync(readmePath).isFile()) {
    return ["Missing specs/README.md"];
  }
  const readme = readFileSync(readmePath, "utf8");
  const issues: string[] = [];
  if (!readme.trim()) issues.push("specs/README.md must not be empty");
  if (LEGACY_PYTHON_SPEC_RE.test(readme)) {
    issues.push("specs/README.md contains legacy Python reference");
  }
  for (const [filename, spec] of Object.entries(EXPECTED_FORMAL_SPECS)) {
    issues.push(...checkOneFormalSpec(specsDir, readme, filename, spec));
  }
  issues.push(...checkTlaTsSpecs(specsDir, readme));
  issues.push(...checkMappedRepoPaths(repoRoot, readme));
  return issues;
}

export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFixture(
  root: string,
  relPath: string,
  content: string,
): string {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

export function hasIssue(issues: readonly string[], needle: string): boolean {
  return issues.some((item) => item.includes(needle));
}

export const VALID_SQL_SCHEMA_QUERY = `
  WITH scoped AS (
    SELECT td.harness AS h, td.session_id AS sid
    FROM introspection.task_diagnostics_snapshot AS td
    WHERE td.is_structural_clean = 1
  )
  SELECT r.harness AS harness, arrayCount(x -> x != '', r.session_ids) AS n_sessions, sum(r.tasks) AS total_tasks
  FROM introspection.daily_anchor_rollups AS r FINAL
  WHERE r.is_clean_interactive = 1 AND r.date >= toDate({start:DateTime64(3, 'UTC')})
    AND r.session_ids[1] IN (SELECT session_id FROM introspection.session_buckets_cache)
  GROUP BY harness ORDER BY total_tasks DESC
`;

export const BAD_SQL_LINT_FIXTURE =
  "SELECT sum(r.compaction_count + r.inferred_compaction_count), " +
  "sum(failed_tool_calls) / sum(r.tool_calls) FROM introspection.daily_anchor_rollups;\n" +
  "SELECT harness, session_id FROM introspection.session_buckets_cache;\n" +
  "SELECT sb.harness FROM introspection.events AS r LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = r.session_id;\n" +
  "CREATE MATERIALIZED VIEW introspection.bad_mv REFRESH EVERY 20 MINUTE OFFSET 0 MINUTE TO introspection.dst AS SELECT 1;\n" +
  "SELECT * FROM introspection.events WHERE name LIKE '%secret%' AND id NOT IN (SELECT id FROM introspection.logs);\n" +
  "SELECT round(1000.0 * sum(a) / nullIf(sum(b), 0), 2) AS refusal_rate FROM introspection.daily_anchor_rollups;\n";

export const BAD_WORKFLOW_FIXTURE = [
  "permissions:",
  "  contents: write",
  "jobs:",
  "  build:",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - run: echo ${{ inputs.time_limit }}",
].join("\n");

export function setupBunWorkflow(bunOption: string): string {
  return (
    "permissions:\n  contents: read\njobs:\n  ci:\n    steps:\n" +
    `      - uses: oven-sh/setup-bun@3d267786b128fe76c2f16a390aa2448b815359f3\n        with:\n          ${bunOption}\n`
  );
}

export function makeFakeLeverRunner(keepData: boolean): CommandExecutor {
  return (argv, _cwd, _timeout, env) => {
    if (argv[0] === "ps") {
      return { returncode: 0, stdout: "", stderr: "", timedOut: false };
    }
    const dataDir = argv[argv.indexOf("--data-dir") + 1]!;
    const evDir = argv[argv.indexOf("--evidence-dir") + 1]!;
    mkdirSync(evDir, { recursive: true });
    if (env?.["DOCKER_HOST"]?.includes("nonexistent")) {
      return {
        returncode: 1,
        stdout: "",
        stderr: `${DOCTOR_MARKER}\n`,
        timedOut: false,
      };
    }
    writeFileSync(join(evDir, "ports"), "19999\n");
    if (keepData) mkdirSync(dataDir, { recursive: true });
    else rmSync(dataDir, { recursive: true, force: true });
    return { returncode: 0, stdout: "ok\n", stderr: "", timedOut: false };
  };
}
