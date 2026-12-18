import { describe, expect, it } from "bun:test";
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

  it("renders deterministic ClickHouse project_buckets SQL parts", () => {
    const tsParts = pb.sqlParts();
    expect(Object.keys(tsParts).length).toBeGreaterThan(0);
    for (const sql of Object.values(tsParts)) {
      expect(sql.length).toBeGreaterThan(0);
      expect(sql).not.toMatch(/\{[a-z_]+\}/);
    }
    expect(JSON.stringify(tsParts)).toContain("code_repo");
    expect(JSON.stringify(tsParts)).toContain("unattributed");
    expect(pb.sqlParts()).toEqual(tsParts);
  });
});

describe("registry and capabilities parity", () => {
  it("loads signal_support.toml registry, aliases, groups, and SQL helpers", () => {
    const reg = regMod.loadRegistry();
    expect(reg.signals.length).toBe(91);
    expect(Object.keys(reg.views).length).toBeGreaterThan(0);
    expect(reg.routes.length).toBeGreaterThan(0);
    expect(reg.support.length).toBeGreaterThan(0);
    expect(Object.keys(reg.harnesses).length).toBeGreaterThanOrEqual(6);
    expect(regMod.registryHarnesses()).toEqual(
      expect.arrayContaining([
        "claude-code",
        "codex-app-server",
        "oh-my-pi",
        "antigravity-cli",
      ]),
    );
    expect(regMod.SERVICE_ALIASES["Codex Desktop"]).toBe("codex-app-server");
    expect(regMod.canonicalServiceName("Codex Desktop")).toBe(
      "codex-app-server",
    );
    expect(regMod.canonicalServiceName("claude-code")).toBe("claude-code");
    const canonSql = regMod.canonicalServiceSql("service_name");
    expect(canonSql).toContain("Codex Desktop");
    expect(canonSql).toContain("codex-app-server");
    const withAliases = regMod.serviceNamesWithAliases([
      "codex-app-server",
      "claude-code",
    ]);
    expect(withAliases).toContain("Codex Desktop");
    expect(withAliases).toContain("codex-app-server");
    expect(withAliases).toContain("claude-code");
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
      expect.arrayContaining([
        "claude-code",
        "codex-app-server",
        "codex_cli_rs",
        "codex_exec",
      ]),
    );
    expect(() => regMod.enabledHarnesses(reg, ["unknown-harness"])).toThrow(
      "unknown harness",
    );
    const allEnabled = regMod.enabledHarnesses(reg, null);
    expect(Array.isArray(regMod.hiddenSignals(reg, allEnabled))).toBe(true);
    expect(regMod.routeCheckStatements(reg).length).toBeGreaterThan(0);
    expect(regMod.harnessRows(reg, ["claude-code"]).length).toBe(
      Object.keys(reg.harnesses).length,
    );
    expect(regMod.registryStatements(reg, allEnabled).length).toBe(6);
  });

  it("loads capabilities from signal_support.toml and projects harness impact", () => {
    const caps = cap.loadCapabilities();
    expect(caps.length).toBe(cap.CAPABILITY_IDS.length);
    expect(caps.map((c) => c.id)).toEqual([...cap.CAPABILITY_IDS]);
    expect(caps[0]!.id).toBe("export");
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

  it("computes deterministic 64-hash MinHash signatures and merges fuzzy clusters", () => {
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
    const sig1 = minhashSignature(features, new Map()).map((v) => v.toString());
    const sig2 = minhashSignature(features, new Map()).map((v) => v.toString());
    expect(sig1).toHaveLength(64);
    expect(sig1).toEqual(sig2);

    const summary = ec.summarizeErrorClusters(fuzzyRecords, {
      similarityThreshold: 0.45,
    });
    expect(summary.total_events).toBe(10);
    expect(summary.clustered_events).toBe(9);
    expect(summary.singleton_events).toBe(1);
    expect(summary.clusters).toHaveLength(2);
    expect(summary.clusters[0]?.total_count).toBe(7);
    expect(summary.clusters[0]?.unique_signatures).toBe(2);
    expect(summary.clusters[0]?.harnesses).toEqual([
      "claude-code",
      "codex-app-server",
    ]);
  });
});
