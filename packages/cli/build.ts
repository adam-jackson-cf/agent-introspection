/**
 * Dev-time deterministic Node >=18 single-file bundler for `agent-introspection`.
 *
 * Run with `bun packages/cli/build.ts` (or `--check` to verify up-to-date output).
 * Outputs:
 *   - `dist/agent-introspection.mjs` (chmod 0o755, `#!/usr/bin/env node` shebang)
 *   - `dist/agent-introspection.mjs.sha256`
 *
 * Strictly verifies the generated bundle with `verifyNode18Bundle()`.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  collectEmbeddedAssets,
  resolveRepoRoot,
  verifyNode18Bundle,
} from "./bundle-assets";

export const BUNDLE_FILENAME = "agent-introspection.mjs";
export const BUNDLE_SHA_FILENAME = `${BUNDLE_FILENAME}.sha256`;

export interface BuildCliOptions {
  readonly repoRoot?: string | undefined;
  readonly outDir?: string | undefined;
  readonly checkOnly?: boolean | undefined;
  readonly embedTelemetryBundles?: boolean | undefined;
}

export interface BuildCliResult {
  readonly outFile: string;
  readonly shaFile: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly checkedImports: readonly string[];
  readonly assetCounts: {
    readonly sql: number;
    readonly profiles: number;
    readonly runtime: number;
  };
}

function renderHydrateSource(
  bundleAssetsPath: string,
  assetsJson: string,
): string {
  return [
    `import { hydrateEmbeddedAssets } from ${JSON.stringify(bundleAssetsPath)};`,
    `hydrateEmbeddedAssets(${assetsJson});`,
    "",
  ].join("\n");
}

function renderEntrySource(mainPath: string): string {
  return [
    `import "./hydrate.ts";`,
    `import { runEntrypoint } from ${JSON.stringify(mainPath)};`,
    `void runEntrypoint(process.argv.slice(2));`,
    "",
  ].join("\n");
}

async function bundleSource(
  repoRoot: string,
  assetsJson: string,
): Promise<string> {
  const tempDir = mkdtempSync(join(tmpdir(), "agent-introspection-cli-build-"));
  try {
    const hydratePath = join(tempDir, "hydrate.ts");
    const entryPath = join(tempDir, "entry.ts");
    const bundleAssetsPath = join(
      repoRoot,
      "packages",
      "cli",
      "bundle-assets.ts",
    );
    const mainPath = join(repoRoot, "packages", "cli", "main.ts");
    writeFileSync(
      hydratePath,
      renderHydrateSource(bundleAssetsPath, assetsJson),
      "utf8",
    );
    writeFileSync(entryPath, renderEntrySource(mainPath), "utf8");
    const built = await Bun.build({
      entrypoints: [entryPath],
      target: "node",
      format: "esm",
      minify: { whitespace: true, syntax: true, identifiers: false },
      sourcemap: "none",
      external: ["bun:sqlite"],
    });
    if (!built.success) {
      const details = built.logs.map((entry) => String(entry)).join("\n");
      throw new Error(`CLI bundle build failed:\n${details}`);
    }
    const artifact = built.outputs[0];
    if (!artifact) {
      throw new Error("CLI bundle build produced no output artifact");
    }
    const raw = await artifact.text();
    const body = raw.startsWith("#!") ? raw.replace(/^#![^\n]*\n/, "") : raw;
    return `#!/usr/bin/env node\n${body}`;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function verifyExistingBundle(
  outFile: string,
  shaFile: string,
  expectedSha: string,
): void {
  if (!existsSync(outFile)) {
    throw new Error(
      `bundled CLI missing at ${outFile}; run \`bun packages/cli/build.ts\``,
    );
  }
  const onDisk = readFileSync(outFile, "utf8");
  verifyNode18Bundle(onDisk);
  const actualSha = createHash("sha256").update(onDisk, "utf8").digest("hex");
  if (actualSha !== expectedSha) {
    throw new Error(
      `bundled CLI at ${outFile} is out of date (expected ${expectedSha.slice(0, 16)}, got ${actualSha.slice(0, 16)}); run \`bun packages/cli/build.ts\``,
    );
  }
  if (!existsSync(shaFile)) {
    throw new Error(
      `checksum file missing at ${shaFile}; run \`bun packages/cli/build.ts\``,
    );
  }
  const expectedShaLine = `${expectedSha}  ${BUNDLE_FILENAME}\n`;
  if (readFileSync(shaFile, "utf8") !== expectedShaLine) {
    throw new Error(
      `checksum file ${shaFile} does not match ${outFile}; run \`bun packages/cli/build.ts\``,
    );
  }
}

/** Build (or `--check`) the deterministic single-file Node >=18 CLI bundle. */
export async function buildCliBundle(
  options: BuildCliOptions = {},
): Promise<BuildCliResult> {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const outDir = resolve(options.outDir ?? join(repoRoot, "dist"));
  const outFile = join(outDir, BUNDLE_FILENAME);
  const shaFile = join(outDir, BUNDLE_SHA_FILENAME);

  const assets = collectEmbeddedAssets(repoRoot, {
    embedTelemetryBundles: options.embedTelemetryBundles,
  });
  const assetsJson = JSON.stringify(assets);
  const content = await bundleSource(repoRoot, assetsJson);
  const verification = verifyNode18Bundle(content);

  const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
  const bytes = Buffer.byteLength(content, "utf8");

  if (options.checkOnly) {
    verifyExistingBundle(outFile, shaFile, sha256);
  } else {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(outFile, content, "utf8");
    chmodSync(outFile, 0o755);
    writeFileSync(shaFile, `${sha256}  ${BUNDLE_FILENAME}\n`, "utf8");
  }

  return {
    outFile,
    shaFile,
    bytes,
    sha256,
    checkedImports: verification.checkedImports,
    assetCounts: {
      sql: Object.keys(assets.sql).length,
      profiles: Object.keys(assets.profiles).length,
      runtime: Object.keys(assets.runtime).length,
    },
  };
}

if (import.meta.main) {
  const checkOnly = process.argv.includes("--check");
  const embedTelemetryBundles = !process.argv.includes("--no-embed-telemetry");
  const outIdx = process.argv.indexOf("--out-dir");
  const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
  const result = await buildCliBundle({
    checkOnly,
    embedTelemetryBundles,
    outDir,
  });
  const kb = (result.bytes / 1024).toFixed(1);
  const mode = checkOnly ? "verified" : "built";
  console.log(
    `${BUNDLE_FILENAME} ${mode}: ${result.outFile} (${kb} KB, sha256=${result.sha256})`,
  );
}
