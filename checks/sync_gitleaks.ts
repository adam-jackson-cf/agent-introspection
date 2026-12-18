/**
 * Syncs the compiled zero-dependency ESM bundle from standalone
 * `adam-jackson-cf/gitleaks-ts` into `telemetry/protocol/gitleaks-ts.vendor.mjs`
 * alongside strict TypeScript declarations (`gitleaks-ts.vendor.d.ts`).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DEFAULT_SOURCE = resolve(REPO_ROOT, "../gitleaks-ts");
const OUT_MJS = resolve(REPO_ROOT, "telemetry/protocol/gitleaks-ts.vendor.mjs");
const OUT_DTS = resolve(
  REPO_ROOT,
  "telemetry/protocol/gitleaks-ts.vendor.d.mts",
);

const DTS_CONTENT = `/**
 * Type declarations for vendored \`@adam-jackson-cf/gitleaks-ts\` bundle.
 * Regenerate via \`bun checks/sync_gitleaks.ts\`.
 */

export type ExposureKind =
  | "prefixed_key"
  | "kv_secret"
  | "pem_key"
  | "jwt"
  | "auth_header"
  | "cli_basic_auth";

export interface Finding {
  readonly ruleId: string;
  readonly exposureKind: ExposureKind;
  readonly secret: string;
  readonly match: string;
  readonly line: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly secretStart: number;
  readonly secretEnd: number;
  readonly entropy: number;
  readonly decodedFrom?: "base64" | "percent";
}

export interface ScanOptions {
  readonly filePath?: string;
  readonly decodeDepth?: number;
  readonly maxInputChars?: number;
  readonly ignoreGitleaksAllow?: boolean;
  readonly allowlistRegexes?: readonly RegExp[];
  readonly filterFinding?: (finding: Finding) => boolean;
}

export interface RedactOptions extends ScanOptions {
  readonly replacement?: string | ((finding: Finding) => string);
}

export interface RedactResult {
  readonly text: string;
  readonly findings: readonly Finding[];
  readonly redacted: boolean;
}

export interface ScannerConfig {
  readonly decodeDepth?: number;
  readonly maxInputChars?: number;
  readonly ignoreGitleaksAllow?: boolean;
  readonly allowlistRegexes?: readonly RegExp[];
  readonly filterFinding?: (finding: Finding) => boolean;
}

export interface Scanner {
  scan(text: string, options?: ScanOptions): readonly Finding[];
  redact(text: string, options?: RedactOptions): RedactResult;
}

export declare function createScanner(config?: ScannerConfig): Scanner;
export declare function scan(
  text: string,
  options?: ScanOptions,
): readonly Finding[];
export declare function redact(
  text: string,
  options?: RedactOptions,
): RedactResult;
export declare function exposureKindForRule(ruleId: string): ExposureKind;
`;

function sourceDirFromArgs(argv: readonly string[]): string {
  const idx = argv.indexOf("--from");
  if (idx >= 0 && argv[idx + 1]) return resolve(argv[idx + 1]!);
  return DEFAULT_SOURCE;
}

function readGitRev(dir: string): string {
  const res = spawnSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  });
  return res.status === 0 ? res.stdout.trim() : "unknown";
}

function main(): void {
  const srcRoot = sourceDirFromArgs(process.argv.slice(2));
  const distFile = resolve(srcRoot, "dist/index.mjs");
  if (!existsSync(distFile)) {
    console.error(
      `Missing gitleaks-ts bundle at ${distFile}; run bun scripts/build.ts in ${srcRoot}`,
    );
    process.exit(1);
  }
  const raw = readFileSync(distFile, "utf8");
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const rev = readGitRev(srcRoot);
  const banner = [
    "// AUTO-SYNCED from https://github.com/adam-jackson-cf/gitleaks-ts",
    `// Source commit: ${rev} | Source SHA-256: ${sha256}`,
    "// Upstream rules: Gitleaks v8.30.1 (MIT License, Copyright (c) 2019 Zachary Rice)",
    "// Regenerate with: bun checks/sync_gitleaks.ts",
    "",
  ].join("\n");
  writeFileSync(OUT_MJS, banner + raw, "utf8");
  writeFileSync(OUT_DTS, DTS_CONTENT, "utf8");
  console.log(
    `Synced gitleaks-ts (${rev}, ${(Buffer.byteLength(raw) / 1024).toFixed(1)} KB, sha256=${sha256.slice(0, 12)}) -> telemetry/protocol/gitleaks-ts.vendor.mjs`,
  );
}

if (import.meta.main) {
  main();
}
