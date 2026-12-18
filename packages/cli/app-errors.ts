/**
 * CLI error-to-exit-code classification and redacted stderr formatting.
 *
 * Parity port of exception handling in `src/agent_introspection/cli/app.py`.
 */

import { FactsError } from "../core/clickhouse";
import { ConfigurationError } from "../core/config";
import { EgressSanitizationError, redactErrorText } from "../core/egress";
import {
  CliUsageError,
  CliValidationError,
  EXIT_CONFIG,
  EXIT_CONFLICT,
  EXIT_FACTS,
  EXIT_INTERNAL,
  EXIT_USAGE,
  EXIT_VALIDATION,
} from "./args";

const VALIDATION_ERROR_NAMES = new Set([
  "CliValidationError",
  "ProfileError",
  "ConfigFileError",
  "ProducerError",
  "TelemetryInstallError",
  "BackupError",
  "RegistryError",
  "TomlParseError",
  "RangeError",
]);

const INTERNAL_ERROR_NAMES = new Set([
  "EgressSanitizationError",
  "ProcessTimeoutError",
  "BinaryNotFoundError",
]);

const PERMISSION_ERRNO_CODES = new Set(["EACCES", "EPERM"]);

function errorCode(error: unknown): string | null {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

function explicitExitCode(error: unknown): number | null {
  if (error !== null && typeof error === "object" && "exitCode" in error) {
    const code = (error as { exitCode?: unknown }).exitCode;
    return typeof code === "number" && Number.isInteger(code) ? code : null;
  }
  return null;
}

function classifyErrno(code: string): number {
  if (PERMISSION_ERRNO_CODES.has(code)) return EXIT_VALIDATION;
  return EXIT_INTERNAL;
}

function classifyByInstance(error: unknown): number | null {
  if (error instanceof CliUsageError) return EXIT_USAGE;
  if (error instanceof ConfigurationError) return EXIT_CONFIG;
  if (error instanceof FactsError) return EXIT_FACTS;
  if (error instanceof EgressSanitizationError) return EXIT_INTERNAL;
  if (error instanceof CliValidationError || error instanceof RangeError) {
    return EXIT_VALIDATION;
  }
  return null;
}

function classifyByName(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  if (VALIDATION_ERROR_NAMES.has(error.name)) return EXIT_VALIDATION;
  if (INTERNAL_ERROR_NAMES.has(error.name)) return EXIT_INTERNAL;
  return null;
}

/** Map a thrown CLI runtime error to the exact Python CLI exit code. */
export function classifyCliExitCode(error: unknown): number {
  const byInstance = classifyByInstance(error);
  if (byInstance !== null) return byInstance;
  const explicit = explicitExitCode(error);
  if (explicit !== null) return explicit;
  const errno = errorCode(error);
  if (errno !== null) return classifyErrno(errno);
  return classifyByName(error) ?? EXIT_CONFLICT;
}

/** Format and redact an error message matching Python `f"{type(exc).__name__}: {exc}"`. */
export function formatCliError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name || "Error";
    return redactErrorText(`${name}: ${error.message}`);
  }
  return redactErrorText(`Error: ${String(error)}`);
}

/** Format and redact an argparse-style `CliUsageError` for stderr. */
export function formatUsageError(error: CliUsageError): string {
  const lines = error.usage
    ? `${error.usage}\n${error.message}`
    : error.message;
  return redactErrorText(lines);
}
