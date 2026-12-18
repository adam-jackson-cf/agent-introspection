import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sqlString } from "../packages/core/clickhouse";
import { loadRegistry, type Registry } from "../packages/facts/registry";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const HARNESSES_MODULE = resolve(
  REPO_ROOT,
  "dashboard",
  "src",
  "harnesses.generated.ts",
);
const PRINT_WIDTH = 80;
const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function quoteString(value: string): string {
  return JSON.stringify(value);
}

function fits(line: string): boolean {
  return line.length <= PRINT_WIDTH;
}

function formatArray(
  head: string,
  items: readonly string[],
  suffix: string,
): string[] {
  const line = `${head} = [${items.join(", ")}]${suffix};`;
  if (fits(line)) return [line];
  return [`${head} = [`, ...items.map((item) => `  ${item},`), `]${suffix};`];
}

function formatProperty(key: string, value: string): string[] {
  const name = IDENTIFIER_RE.test(key) ? key : quoteString(key);
  const line = `  ${name}: ${value},`;
  return fits(line) ? [line] : [`  ${name}:`, `    ${value},`];
}

function formatAssignment(head: string, value: string): string[] {
  const line = `${head} = ${value};`;
  return fits(line) ? [line] : [`${head} =`, `  ${value};`];
}

export function renderHarnesses(registry?: Registry): string {
  const harnesses = (registry ?? loadRegistry()).harnesses;
  const keys = Object.keys(harnesses);
  const services = keys.map((key) => sqlString(key)).join(", ");
  const lines = [
    ...formatArray(
      "export const HARNESSES",
      keys.map((key) => quoteString(key)),
      " as const",
    ),
    "export type Harness = (typeof HARNESSES)[number];",
    "",
    "export const HARNESS_LABEL: Record<Harness, string> = {",
    ...Object.entries(harnesses).flatMap(([key, label]) =>
      formatProperty(key, quoteString(label)),
    ),
    "};",
    "",
    ...formatAssignment(
      "export const HARNESS_SERVICES_SQL",
      quoteString(services),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  targetPath: string = HARNESSES_MODULE,
): number {
  const text = renderHarnesses();
  if (argv.includes("--check")) {
    if (existsSync(targetPath) && readFileSync(targetPath, "utf8") === text) {
      return 0;
    }
    console.log(
      `${basename(targetPath)} is out of date; run bun checks/render_harnesses.ts`,
    );
    return 1;
  }
  writeFileSync(targetPath, text, "utf8");
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
