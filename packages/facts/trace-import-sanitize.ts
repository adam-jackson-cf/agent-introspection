/**
 * Sanitization, command-shape, target, and exposure helpers for local trace import.
 *
 * Parity port of `src/agent_introspection/facts/trace_import_sanitize.py`.
 */

import { commandShape, type CommandShape } from "../core/command-shape";
import { canonicalJsonStringify } from "../core/egress";
import {
  buildExposureSnippetStrict,
  detectExposureKindsStrict,
  sanitizeTarget,
} from "../core/redact";
import {
  HOME_FALLBACK_RE,
  MAX_TARGETS,
  TARGET_CHARS,
  sha256Hex,
} from "./trace-import-sanitize-text";

export {
  ATTR_STR_CHARS,
  ERROR_MSG_CHARS,
  HOOK_FORBIDDEN_KEYS,
  LOG_FORBIDDEN_KEYS,
  MAX_TARGETS,
  SIGNATURE_CHARS,
  SPAN_FORBIDDEN_KEYS,
  TARGET_CHARS,
  extractExitCode,
  normalizeFailureSignature,
  sanitizeAttrMap,
  sanitizeDisplayPath,
  sanitizeText,
  sanitizeWorkdir,
  sha256Hex,
  truncateUtf8,
} from "./trace-import-sanitize-text";

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PATH_KEYS = [
  "path",
  "file_path",
  "notebook_path",
  "Path",
  "TargetFile",
  "filepath",
  "AbsolutePath",
  "SearchPath",
  "DirectoryPath",
] as const;
const CMD_KEYS = ["command", "cmd", "CommandLine"] as const;
const PATCH_FILE_RE = /\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)/g;
const PATH_TOKEN_RE =
  /^[~.]{0,2}\/?[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*\/?$/;
const FILE_EXT_RE =
  /\.(?:md|py|ts|tsx|js|mjs|json|jsonl|toml|ya?ml|sh|sql|txt|lock|css|html|rs|go|sqlite3?|cfg|ini|csv|xml|plist|log)$/;
const SENSITIVE_BASE_RE =
  /^(?:\.env(?:\.[A-Za-z0-9_.-]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[A-Za-z0-9_.@+-]+\.(?:pem|key|p12|pfx))$/i;
const NUMBER_RE = /^[0-9.]+$/;
const SEGMENT_SPLIT_RE = /\s*(?:&&|\|\||;|\||\n)\s*/;
const ENV_BYPASS_RE =
  /^(?:(?:env\s+|[A-Za-z_][A-Za-z0-9_]*=[^\s;&|\n]*\s+)*)(?:HUSKY=0(?:\s|$)|SKIP=)/;
const BYPASS_INLINE_RE =
  /(?:\bgit\b[^;&|\n]*(?:--no-verify|--no-gpg-sign)|(?:^|[\s"'&;|])HUSKY=0|(?:^|[\s"'&;|])SKIP=)/;
const BYPASS_IGNORED_HEADS: ReadonlySet<string> = new Set([
  "grep",
  "rg",
  "egrep",
  "fgrep",
  "cat",
  "sed",
  "awk",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "bun",
  "pytest",
  "uv",
  "python",
  "python3",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "echo",
  "printf",
  "jq",
  "ls",
  "find",
  "fd",
  "pwd",
  "mkdir",
  "py_compile",
]);
const COLLECT_LIMIT = 32_768;

export interface ExposureInfo {
  readonly kinds: readonly string[];
  readonly surface: string;
  readonly snippet: string;
}

export interface ArgsInfo {
  readonly args_hash: string;
  readonly args_length: number;
  readonly command: string;
  readonly targets: readonly string[];
  readonly shape: CommandShape | null;
  readonly gate_bypass: number;
  readonly exposure: ExposureInfo | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Split a shell command into non-env-assignment whitespace tokens. */
export function commandTokens(command: string): string[] {
  return command
    .split(/\s+/)
    .filter((token) => token.length > 0 && !ENV_ASSIGNMENT_RE.test(token));
}

export function detectExposure(
  text: string,
  surface: string,
): ExposureInfo | null {
  if (!text) return null;
  const kinds = detectExposureKindsStrict(text);
  if (kinds.length === 0) return null;
  const rawSnippet = buildExposureSnippetStrict(text);
  const snippet = rawSnippet
    ? rawSnippet.replace(HOME_FALLBACK_RE, "~").slice(0, 96)
    : "";
  return { kinds, surface, snippet };
}

export function attachExposureStrings(
  attrs: Record<string, string>,
  exposure: ExposureInfo | null,
  prefix = "x.",
): void {
  if (exposure === null) return;
  attrs[`${prefix}exposure_kinds`] = JSON.stringify([...exposure.kinds]);
  attrs[`${prefix}exposure_surface`] = exposure.surface;
  if (exposure.snippet) {
    attrs[`${prefix}exposure_snippet`] = exposure.snippet;
  }
}

export function detectGateBypass(command: string, head: string): number {
  if (!command) return 0;
  for (const seg of command.split(SEGMENT_SPLIT_RE)) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    if (ENV_BYPASS_RE.test(trimmed)) return 1;
    const tokens = commandTokens(trimmed);
    const first = tokens[0];
    const segHead =
      first !== undefined
        ? (first.split("/").pop() ?? "").toLowerCase()
        : head.toLowerCase();
    if (!BYPASS_IGNORED_HEADS.has(segHead) && BYPASS_INLINE_RE.test(trimmed)) {
      return 1;
    }
  }
  return 0;
}

function commandTextFromArgs(args: unknown): string {
  if (!isPlainRecord(args)) return "";
  for (const key of CMD_KEYS) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val;
    if (
      Array.isArray(val) &&
      val.every((part): part is string => typeof part === "string")
    ) {
      const joined = val.join(" ").trim();
      if (joined) return joined;
    }
  }
  return "";
}

function isPathToken(token: string): boolean {
  if (!token || token.startsWith("-") || NUMBER_RE.test(token)) return false;
  if (!PATH_TOKEN_RE.test(token)) return false;
  return (
    token.includes("/") ||
    FILE_EXT_RE.test(token) ||
    SENSITIVE_BASE_RE.test(token)
  );
}

function collectRawTargets(
  args: unknown,
  canonical: string,
  command: string,
): string[] {
  const rawTargets: string[] = [];
  if (isPlainRecord(args)) {
    for (const key of PATH_KEYS) {
      const val = args[key];
      if (typeof val === "string" && val.trim()) rawTargets.push(val);
    }
  }
  for (const match of canonical.matchAll(PATCH_FILE_RE)) {
    if (match[1]) rawTargets.push(match[1]);
  }
  if (command) {
    for (const tok of commandTokens(command).slice(1)) {
      const cleaned = tok.replace(/^["']+/, "").replace(/["';,)]+$/, "");
      if (isPathToken(cleaned)) rawTargets.push(cleaned);
    }
  }
  return rawTargets;
}

export function extractTargets(
  args: unknown,
  canonical: string,
  command: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of collectRawTargets(args, canonical, command)) {
    const safe = sanitizeTarget(item)
      .replace(HOME_FALLBACK_RE, "~")
      .slice(0, TARGET_CHARS);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    out.push(safe);
    if (out.length >= MAX_TARGETS) break;
  }
  return out;
}

export function targetsJson(
  targets: readonly string[],
  maxJsonChars?: number,
): string {
  const items = [...targets];
  if (maxJsonChars === undefined) return JSON.stringify(items);
  while (items.length > 0) {
    const encoded = JSON.stringify(items);
    if (encoded.length <= maxJsonChars) return encoded;
    items.pop();
  }
  return "[]";
}

function collectStrings(
  value: unknown,
  out: string[],
  state: { total: number },
): void {
  if (state.total >= COLLECT_LIMIT) return;
  if (typeof value === "string") {
    if (value) {
      const clipped = value.slice(0, COLLECT_LIMIT);
      out.push(clipped);
      state.total += clipped.length;
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, state);
    return;
  }
  if (isPlainRecord(value)) {
    for (const item of Object.values(value)) collectStrings(item, out, state);
  }
}

function serializeCanonicalArgs(args: unknown, rawText: string): string {
  if (args !== null && args !== undefined && typeof args !== "string") {
    try {
      return canonicalJsonStringify(args);
    } catch {
      return String(args);
    }
  }
  return typeof args === "string" ? args : rawText;
}

export function canonicalArgsInfo(args: unknown, rawText = ""): ArgsInfo {
  const canonical = serializeCanonicalArgs(args, rawText);
  const command = commandTextFromArgs(args);
  const targets = extractTargets(args, canonical, command);
  const shape = command ? commandShape(command) : null;
  const gateBypass = command ? detectGateBypass(command, shape?.head ?? "") : 0;
  const parts: string[] = [];
  if (args !== null && args !== undefined) {
    collectStrings(args, parts, { total: 0 });
  }
  const scanSource = parts.length > 0 ? parts.join("\n") : canonical;
  return {
    args_hash: sha256Hex(canonical).slice(0, 16),
    args_length: Buffer.byteLength(canonical, "utf8"),
    command,
    targets,
    shape,
    gate_bypass: gateBypass,
    exposure: detectExposure(scanSource, "tool_arguments"),
  };
}
