/**
 * Deterministic single-file zero-dependency bundler for `relay.mjs` and `gateway.mjs`.
 *
 * Outputs:
 *   - telemetry/dist/relay.mjs (+ telemetry/dist/relay.mjs.sha256)
 *   - src/agent_introspection/host/runtime/relay.mjs
 *   - telemetry/dist/gateway.mjs (+ telemetry/dist/gateway.mjs.sha256)
 *   - src/agent_introspection/host/runtime/gateway.mjs
 *
 * Verifies strictly zero non-`node:*` imports in every output bundle.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const JS_SCANNER = new Bun.Transpiler({ loader: "js" });

interface BundleTarget {
  name: string;
  entry: string;
  sourceDirs: readonly string[];
  distDir: string;
  distFile: string;
  shaFile: string;
  packagedFile: string;
}

const TARGETS: readonly BundleTarget[] = [
  {
    name: "relay.mjs",
    entry: join(REPO_ROOT, "telemetry", "relay", "cli.ts"),
    sourceDirs: [
      join(REPO_ROOT, "telemetry", "protocol"),
      join(REPO_ROOT, "telemetry", "relay"),
    ],
    distDir: join(REPO_ROOT, "telemetry", "dist"),
    distFile: join(REPO_ROOT, "telemetry", "dist", "relay.mjs"),
    shaFile: join(REPO_ROOT, "telemetry", "dist", "relay.mjs.sha256"),
    packagedFile: join(
      REPO_ROOT,
      "src",
      "agent_introspection",
      "host",
      "runtime",
      "relay.mjs",
    ),
  },
  {
    name: "gateway.mjs",
    entry: join(REPO_ROOT, "telemetry", "gateway", "cli.ts"),
    sourceDirs: [
      join(REPO_ROOT, "telemetry", "protocol"),
      join(REPO_ROOT, "telemetry", "gateway"),
    ],
    distDir: join(REPO_ROOT, "telemetry", "dist"),
    distFile: join(REPO_ROOT, "telemetry", "dist", "gateway.mjs"),
    shaFile: join(REPO_ROOT, "telemetry", "dist", "gateway.mjs.sha256"),
    packagedFile: join(
      REPO_ROOT,
      "src",
      "agent_introspection",
      "host",
      "runtime",
      "gateway.mjs",
    ),
  },
];

function collectSourceFiles(roots: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (p: string): void => {
    const st = statSync(p);
    if (st.isFile()) {
      if (
        p.endsWith(".ts") &&
        !p.endsWith(".test.ts") &&
        !p.endsWith("/support.ts")
      ) {
        files.push(p);
      }
      return;
    }
    for (const entry of readdirSync(p).toSorted()) {
      walk(join(p, entry));
    }
  };
  for (const root of roots) walk(root);
  return [...new Set(files)].toSorted();
}

function computeSourceSha256(roots: readonly string[]): string {
  const hash = createHash("sha256");
  for (const file of collectSourceFiles(roots)) {
    hash.update(relative(REPO_ROOT, file), "utf8");
    hash.update("\0", "utf8");
    hash.update(readFileSync(file));
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function verifyZeroExternalImports(name: string, content: string): void {
  const source = content.replace(/^#![^\n]*\n/, "");
  for (const imp of JS_SCANNER.scanImports(source)) {
    const spec = imp.path;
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
  const sourceSha = computeSourceSha256(target.sourceDirs);
  const stamp = `export const SOURCE_SHA256 = "${sourceSha}";`;
  const body = raw.startsWith("#!") ? raw.replace(/^#![^\n]*\n/, "") : raw;
  const content = `#!/usr/bin/env node\n${stamp}\n${body}`;
  verifyZeroExternalImports(target.name, content);

  const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
  const bytes = Buffer.byteLength(content, "utf8");
  if (checkOnly) {
    const packaged = readFileSync(target.packagedFile, "utf8");
    verifyZeroExternalImports(target.name, packaged);
    if (!packaged.includes(stamp)) {
      throw new Error(
        `packaged ${target.name} is out of date (${stamp} missing); run \`bun telemetry/build.ts\``,
      );
    }
    return { name: target.name, bytes, sha256 };
  }

  mkdirSync(target.distDir, { recursive: true });
  mkdirSync(resolve(target.packagedFile, ".."), { recursive: true });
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
