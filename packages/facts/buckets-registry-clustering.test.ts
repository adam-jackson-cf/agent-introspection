import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import * as cap from "./capabilities";
import * as ec from "./error-clustering";
import { minhashSignature } from "./error-clustering-lsh";
import * as pb from "./project-buckets";
import * as regMod from "./registry";

const REPO_ROOT = resolve(import.meta.dir, "../..");

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8")) as T;
}

function runPythonJson<T>(script: string): T {
  const out = execFileSync("uv", ["run", "python", "-c", script], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return JSON.parse(out) as T;
}

interface BucketsFixture {
  bucket_classes: {
    bucket: string;
    bucket_class: string;
    activity_category: string;
  }[];
  expand_bucket_class_filter: {
    bucket_class: string;
    include_unattributed: boolean;
    expected: string[];
  }[];
  normalize_path: { raw: string; expected: [string, string] | null }[];
}

interface ErrorClusteringFixture {
  normalize_signature: { raw: string; normalized: string }[];
  records: ec.ErrorRecord[];
  summary: ec.ErrorClusterSummary;
}

interface PyRegistrySnapshot extends regMod.Registry {
  registry_harnesses: string[];
  canonical_sql: string;
  aliases_with_codex: string[];
  enabled_codex: string[];
  hidden_all: regMod.RegistryRow[];
  route_checks: string[];
}

describe("project-buckets parity", () => {
  const fixture = readJson<BucketsFixture>(
    "tests/fixtures/migration/command_shape_buckets.json",
  );

  it("matches bucket_classes and activity_category fixture 100%", () => {
    for (const row of fixture.bucket_classes) {
      expect(pb.bucketClassFor(row.bucket)).toBe(row.bucket_class);
      expect(pb.activityCategoryFor(row.bucket_class)).toBe(
        row.activity_category,
      );
    }
  });

  it("matches expand_bucket_class_filter fixture 100%", () => {
    for (const row of fixture.expand_bucket_class_filter) {
      expect(
        pb.expandBucketClassFilter(row.bucket_class, row.include_unattributed),
      ).toEqual(row.expected);
    }
    expect(() => pb.expandBucketClassFilter("nonexistent")).toThrow(
      "unknown bucket_class",
    );
  });

  it("matches normalize_path fixture and repo/key fallbacks", () => {
    for (const row of fixture.normalize_path) {
      expect(pb.normalizePath(row.raw)).toEqual(row.expected);
    }
    const extra: readonly [string, readonly [string, string]][] = [
      ["/Users/a/.orca/bots/triage/run.sh", ["bot:triage", "automated_bot"]],
      [
        "/Users/a/.local/state/pr-lander/worktrees/org__agent-rails/pr-1",
        ["agent-rails", "code_repo"],
      ],
      ["/Users/a/worktrees/eval/raidar/src", ["eval:raidar", "eval_sandbox"]],
      [
        "/Users/a/orca/workspaces/.agents/foo",
        ["dot-agents", "config_tooling"],
      ],
      [
        "/tmp/claude-1000/-Users-a--omp/x",
        ["oh-my-pi-config", "config_tooling"],
      ],
    ];
    for (const [raw, expected] of extra) {
      expect(pb.normalizePath(raw)).toEqual(expected);
    }
    expect(pb.canonRepoToken("raidar-worktrees/")).toBe("raidar");
    expect(pb.normalizeRepoKeyFallback("memories")).toEqual([
      "system:codex-memories",
      "system_memory",
    ]);
    expect(pb.normalizeRepoKeyFallback("build-all-hands-q4")).toEqual([
      "docs:planning",
      "docs_planning",
    ]);
    expect(pb.normalizeRepoKeyFallback("repo")).toBeNull();
  });

  it("matches Python project_buckets_sql.sql_parts() byte-for-byte", () => {
    const pyParts = runPythonJson<Record<string, string>>(
      "import json; from agent_introspection.facts import project_buckets_sql; print(json.dumps(project_buckets_sql.sql_parts()))",
    );
    const tsParts = pb.sqlParts();
    expect(Object.keys(tsParts)).toEqual(Object.keys(pyParts));
    for (const [key, pySql] of Object.entries(pyParts)) {
      expect(tsParts[key]).toBe(pySql);
    }
  });
});

describe("registry and capabilities parity", () => {
  it("matches Python load_registry() and SQL helpers against signal_support.toml", () => {
    const pyData = runPythonJson<PyRegistrySnapshot>(
      [
        "import json",
        "from agent_introspection.facts import registry as r",
        "reg = r.load_registry()",
        "print(json.dumps({",
        "  'signals': reg.signals, 'routes': reg.routes, 'support': reg.support,",
        "  'strays': reg.strays, 'excluded': reg.excluded, 'harnesses': reg.harnesses,",
        "  'views': reg.views, 'requires': {k: list(v) for k, v in reg.requires.items()},",
        "  'producers': reg.producers, 'registry_harnesses': list(r.registry_harnesses()),",
        "  'canonical_sql': r.canonical_service_sql('service_name'),",
        "  'aliases_with_codex': list(r.service_names_with_aliases(['codex-app-server', 'claude-code'])),",
        "  'enabled_codex': list(r.enabled_harnesses(reg, ['codex', 'claude-code'])),",
        "  'hidden_all': r.hidden_signals(reg, r.enabled_harnesses(reg, None)),",
        "  'route_checks': r.route_check_statements(reg),",
        "}))",
      ].join("\n"),
    );

    const reg = regMod.loadRegistry();
    expect({ ...reg }).toEqual({
      signals: pyData.signals,
      routes: pyData.routes,
      support: pyData.support,
      strays: pyData.strays,
      excluded: pyData.excluded,
      harnesses: pyData.harnesses,
      views: pyData.views,
      requires: pyData.requires,
      producers: pyData.producers,
    });
    expect(regMod.registryHarnesses()).toEqual(pyData.registry_harnesses);
    expect(regMod.SERVICE_ALIASES["Codex Desktop"]).toBe("codex-app-server");
    expect(regMod.canonicalServiceName("Codex Desktop")).toBe(
      "codex-app-server",
    );
    expect(regMod.canonicalServiceName("claude-code")).toBe("claude-code");
    expect(regMod.canonicalServiceSql("service_name")).toBe(
      pyData.canonical_sql,
    );
    expect(
      regMod.serviceNamesWithAliases(["codex-app-server", "claude-code"]),
    ).toEqual(pyData.aliases_with_codex);
    expect(regMod.harnessGroupMembers("codex")).toEqual([
      "codex-app-server",
      "codex_cli_rs",
      "codex_exec",
    ]);
    expect(regMod.harnessGroupMembers("claude-code")).toEqual(["claude-code"]);
    expect(regMod.enabledFilter("harness")).toContain(
      "introspection.harnesses",
    );
    expect(regMod.enabledHarnesses(reg, ["codex", "claude-code"])).toEqual(
      pyData.enabled_codex,
    );
    expect(() => regMod.enabledHarnesses(reg, ["unknown-harness"])).toThrow(
      "unknown harness",
    );
    const allEnabled = regMod.enabledHarnesses(reg, null);
    expect(regMod.hiddenSignals(reg, allEnabled)).toEqual(pyData.hidden_all);
    expect(regMod.routeCheckStatements(reg)).toEqual(pyData.route_checks);
    expect(regMod.harnessRows(reg, ["claude-code"]).length).toBe(
      Object.keys(reg.harnesses).length,
    );
    expect(regMod.registryStatements(reg, allEnabled).length).toBe(6);
  });

  it("matches Python load_capabilities() and capability projection", () => {
    const pyCaps = runPythonJson<
      {
        id: string;
        title: string;
        need: string;
        check: string;
        hints: cap.CapabilityHints;
      }[]
    >(
      "import json; from agent_introspection.facts import capabilities as c; print(json.dumps([{'id': x.id, 'title': x.title, 'need': x.need, 'check': x.check, 'hints': {k: list(v) for k, v in x.hints.items()}} for x in c.load_capabilities()]))",
    );
    const caps = cap.loadCapabilities();
    expect(caps.length).toBe(cap.CAPABILITY_IDS.length);
    expect(
      caps.map(({ id, title, need, check, hints }) => ({
        id,
        title,
        need,
        check,
        hints,
      })),
    ).toEqual(pyCaps);
    expect(caps[0]!.matches("attribute_keys", "service.name")).toBe(true);
    expect(caps[0]!.matches("span_names", "service.name")).toBe(false);

    const claims: Record<string, cap.CapabilityClaim> = {
      export: { status: "native", evidence: "ok" },
      session_identity: { status: "hook_available", evidence: "hook" },
    };
    const statuses = cap.statusesFor(claims, "s1", [
      "export",
      "session_identity",
    ]);
    expect(cap.outcome(Object.values(statuses))).toBe(cap.REACHABLE_WITH_WORK);
    expect(cap.outcome(["not_applicable", "missing"])).toBe(cap.NOT_APPLICABLE);
    expect(cap.outcome(["missing", "unverified"])).toBe(cap.UNREACHABLE);
    expect(cap.outcome(["unverified", "native"])).toBe(cap.UNKNOWN);
    expect(cap.outcome(["native", "hook"])).toBe(cap.REACHABLE);

    const reg = regMod.loadRegistry();
    const profile: cap.CapabilityProfile = {
      key: "candidate-a",
      registryKeys: [],
      claims: () => claims,
    };
    expect(Object.keys(cap.project(profile, reg)).length).toBe(
      Object.keys(reg.requires).length,
    );
    const imp = cap.impact(null, profile, reg);
    expect(imp.candidate).toBe("candidate-a");
    expect(imp.visible_now.length).toBeGreaterThan(0);
    expect(imp.hidden.length).toBeGreaterThan(0);
  });
});

describe("error-clustering parity", () => {
  const fixture = readJson<ErrorClusteringFixture>(
    "tests/fixtures/migration/error_clustering.json",
  );

  it("matches normalize_signature and summary fixture 100%", () => {
    for (const item of fixture.normalize_signature) {
      expect(ec.normalizeSignature(item.raw)).toBe(item.normalized);
    }
    expect(ec.summarizeErrorClusters(fixture.records)).toEqual(fixture.summary);
  });

  it("matches Python 64-hash MinHash values and fuzzy clustering bit-for-bit", () => {
    const features = ["w:connection", "w:refused", "c:con", "c:ref"];
    const fuzzyRecords: ec.ErrorRecord[] = [
      {
        signature:
          "TypeError: cannot read property foo of undefined at /tmp/a/x.ts:12",
        count: 4,
        harness: "claude-code",
        project_bucket: "agent-introspection",
      },
      {
        signature:
          "TypeError: cannot read property bar of undefined at /tmp/b/y.ts:99",
        count: 3,
        harness: "codex-app-server",
        project_bucket: "agent-introspection",
      },
      {
        signature: "ECONNRESET socket hang up on localhost:8123 after 500ms",
        count: 2,
        harness: "oh-my-pi",
        project_bucket: "raidar",
      },
      {
        signature: "Unique one-off syntax failure in parser.ts:7",
        count: 1,
        harness: "oh-my-pi",
        project_bucket: "raidar",
      },
    ];
    const pyRes = runPythonJson<{
      minhash: string[];
      summary: ec.ErrorClusterSummary;
    }>(
      [
        "import json",
        "from agent_introspection.facts import error_clustering as ec",
        `mh = ec._minhash_signature(${JSON.stringify(features)}, {})`,
        `recs = [ec.ErrorRecord(**r) for r in ${JSON.stringify(fuzzyRecords)}]`,
        "print(json.dumps({'minhash': [str(v) for v in mh], 'summary': ec.summarize_error_clusters(recs, similarity_threshold=0.45)}))",
      ].join("\n"),
    );

    const tsMinhash = minhashSignature(features, new Map()).map((v) =>
      v.toString(),
    );
    expect(tsMinhash).toEqual(pyRes.minhash);
    expect(
      ec.summarizeErrorClusters(fuzzyRecords, { similarityThreshold: 0.45 }),
    ).toEqual(pyRes.summary);
  });
});
