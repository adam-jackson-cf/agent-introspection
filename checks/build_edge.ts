/**
 * Deterministic single-file zero-dependency bundler for `edge.mjs` and `ingest.mjs`.
 *
 * Outputs:
 *   - edge/dist/edge.mjs (+ edge/dist/edge.mjs.sha256)
 *   - src/agent_introspection/hook_runtime/edge.mjs
 *   - ingest/dist/ingest.mjs (+ ingest/dist/ingest.mjs.sha256)
 *   - src/agent_introspection/hook_runtime/ingest.mjs
 *
 * Verifies strictly zero non-`node:*` imports in every output bundle.
 */

import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const IMPORT_RE =
  /\bfrom\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;

interface BundleTarget {
  name: string;
  entry: string;
  distDir: string;
  distFile: string;
  shaFile: string;
  packagedFile: string;
}

const TARGETS: readonly BundleTarget[] = [
  {
    name: "edge.mjs",
    entry: join(REPO_ROOT, "edge", "src", "cli.ts"),
    distDir: join(REPO_ROOT, "edge", "dist"),
    distFile: join(REPO_ROOT, "edge", "dist", "edge.mjs"),
    shaFile: join(REPO_ROOT, "edge", "dist", "edge.mjs.sha256"),
    packagedFile: join(
      REPO_ROOT,
      "src",
      "agent_introspection",
      "hook_runtime",
      "edge.mjs",
    ),
  },
  {
    name: "ingest.mjs",
    entry: join(REPO_ROOT, "ingest", "src", "server.ts"),
    distDir: join(REPO_ROOT, "ingest", "dist"),
    distFile: join(REPO_ROOT, "ingest", "dist", "ingest.mjs"),
    shaFile: join(REPO_ROOT, "ingest", "dist", "ingest.mjs.sha256"),
    packagedFile: join(
      REPO_ROOT,
      "src",
      "agent_introspection",
      "hook_runtime",
      "ingest.mjs",
    ),
  },
];

function verifyZeroExternalImports(name: string, content: string): void {
  for (const match of content.matchAll(IMPORT_RE)) {
    const spec = match[1] ?? match[2] ?? "";
    if (spec && !spec.startsWith("node:")) {
      throw new Error(`${name} contains non-stdlib import: ${spec}`);
    }
  }
}

async function buildTarget(
  target: BundleTarget,
  checkOnly: boolean,
): Promise<{ name: string; bytes: number; sha256: string }> {
  const result = await Bun.build({
    entrypoints: [target.entry],
    target: "node",
    format: "esm",
    minify: true,
    sourcemap: "none",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`${target.name} build failed`);
  }
  const output = result.outputs[0];
  if (!output) throw new Error(`${target.name} produced no output`);
  const raw = await output.text();
  const content = raw.startsWith("#!") ? raw : `#!/usr/bin/env node\n${raw}`;
  verifyZeroExternalImports(target.name, content);

  const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
  const bytes = Buffer.byteLength(content, "utf8");
  if (checkOnly) {
    if (readFileSync(target.packagedFile, "utf8") !== content) {
      throw new Error(
        `packaged ${target.name} is out of date; run \`bun checks/build_edge.ts\``,
      );
    }
    return { name: target.name, bytes, sha256 };
  }

  mkdirSync(target.distDir, { recursive: true });
  writeFileSync(target.distFile, content, "utf8");
  chmodSync(target.distFile, 0o755);
  writeFileSync(target.shaFile, `${sha256}  ${target.name}\n`, "utf8");
  writeFileSync(target.packagedFile, content, "utf8");
  chmodSync(target.packagedFile, 0o755);
  return { name: target.name, bytes, sha256 };
}

export async function buildAllBundles(
  checkOnly = false,
): Promise<Array<{ name: string; bytes: number; sha256: string }>> {
  const results = [];
  for (const target of TARGETS) {
    results.push(await buildTarget(target, checkOnly));
  }
  return results;
}

if (import.meta.main) {
  const checkOnly = process.argv.includes("--check");
  const results = await buildAllBundles(checkOnly);
  for (const info of results) {
    console.log(
      `${info.name} ${checkOnly ? "verified" : "built"}: ${(info.bytes / 1024).toFixed(1)} KB, sha256=${info.sha256.slice(0, 16)}...`,
    );
  }
}
