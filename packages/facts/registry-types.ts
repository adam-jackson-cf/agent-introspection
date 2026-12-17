/**
 * Shared types, constants, and TOML file loader for the signal registry and capabilities.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DATABASE = "introspection";
export const REGISTRY_FILE = "signal_support.toml";

export const REACHES: ReadonlySet<string> = new Set([
  "aligned",
  "differs",
  "not applicable",
]);

export const HARNESS_GROUPS: Readonly<Record<string, readonly string[]>> = {
  codex: ["codex-app-server", "codex_cli_rs", "codex_exec"],
};

export const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  "Codex Desktop": "codex-app-server",
};

export const ENABLED_HARNESSES = `(SELECT harness FROM ${DATABASE}.harnesses WHERE enabled = 1)`;

export const SOURCE_TABLES: Readonly<Record<string, string>> = {
  spans: "spans",
  logs: "logs",
  hooks: "hook_rows",
};

export type RegistryRow = Record<string, string | number>;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

export interface Registry {
  readonly signals: readonly RegistryRow[];
  readonly routes: readonly RegistryRow[];
  readonly support: readonly RegistryRow[];
  readonly strays: readonly RegistryRow[];
  readonly excluded: readonly RegistryRow[];
  readonly harnesses: Readonly<Record<string, string>>;
  readonly views: Readonly<Record<string, string>>;
  readonly requires: Readonly<Record<string, readonly string[]>>;
  readonly producers: Readonly<Record<string, string>>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireCondition(
  condition: boolean,
  message: string,
): asserts condition {
  if (!condition) {
    throw new RegistryError(message);
  }
}

export function requireText(
  entry: Readonly<Record<string, unknown>>,
  key: string,
  where: string,
): string {
  const value = entry[key];
  requireCondition(
    typeof value === "string" && value.trim() !== "",
    `${where}: ${key} must be text`,
  );
  return value;
}

const SQL_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../src/agent_introspection/facts/sql",
);

export function readRegistryText(fileName = REGISTRY_FILE): string {
  return readFileSync(join(SQL_DIR, fileName), "utf8");
}
