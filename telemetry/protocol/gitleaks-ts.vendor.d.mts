/**
 * Type declarations for vendored `@adam-jackson-cf/gitleaks-ts` bundle.
 * Regenerate via `bun checks/sync_gitleaks.ts`.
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
