/**
 * Shared types, error classes, and typed value extractors for the zero-dep CLI parser.
 */

export const EXIT_USAGE = 2;
export const EXIT_CONFIG = 10;
export const EXIT_FACTS = 30;
export const EXIT_VALIDATION = 50;
export const EXIT_CONFLICT = 60;
export const EXIT_INTERNAL = 70;

export class CliUsageError extends Error {
  readonly exitCode = EXIT_USAGE;
  readonly usage: string;

  constructor(message: string, usage = "") {
    super(message);
    this.name = "CliUsageError";
    this.usage = usage;
  }
}

export class CliHelpRequested extends Error {
  readonly exitCode = 0;
  readonly helpText: string;

  constructor(helpText: string) {
    super("help requested");
    this.name = "CliHelpRequested";
    this.helpText = helpText;
  }
}

export class CliValidationError extends Error {
  readonly exitCode = EXIT_VALIDATION;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CliValidationError";
  }
}

export type ValueParser<T = unknown> = (raw: string) => T;

export type OptionKind =
  "flag" | "boolean-optional" | "value" | "append" | "extend";

export interface OptionSpec {
  readonly names: readonly string[];
  readonly dest: string;
  readonly kind: OptionKind;
  readonly help?: string | undefined;
  readonly metavar?: string | undefined;
  readonly required?: boolean | undefined;
  readonly choices?: readonly string[] | undefined;
  readonly defaultValue?: unknown;
  readonly parse?: ValueParser | undefined;
}

export type PositionalNargs = "1" | "?" | "*" | "+";

export interface PositionalSpec {
  readonly name: string;
  readonly dest: string;
  readonly help?: string | undefined;
  readonly metavar?: string | undefined;
  readonly nargs: PositionalNargs;
  readonly choices?: readonly string[] | undefined;
  readonly defaultValue?: unknown;
  readonly parse?: ValueParser | undefined;
}

export interface SubparsersSpec {
  readonly dest: string;
  readonly required: boolean;
  readonly help?: string | undefined;
  readonly parsers: Map<string, ParserNode>;
  readonly aliases: Map<string, string>;
}

export interface ParserNode {
  readonly prog: string;
  readonly name: string;
  readonly help?: string | undefined;
  readonly description?: string | undefined;
  readonly parent: ParserNode | null;
  readonly options: OptionSpec[];
  readonly positionals: PositionalSpec[];
  readonly defaults: Record<string, unknown>;
  subparsers: SubparsersSpec | null;
}

export type ParsedArgs = Record<string, unknown>;

/** Derive Python-argparse-compatible snake_case dest from option flags. */
export function deriveDest(names: readonly string[]): string {
  const longName = names.find((name) => name.startsWith("--"));
  const chosen = longName ?? names[0] ?? "";
  return chosen.replace(/^-+/, "").replaceAll("-", "_");
}

/** Parse a strict base-10 integer matching Python `int(value)`. */
export function parseIntArg(raw: string): number {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new CliUsageError(`invalid int value: '${raw}'`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value)) {
    throw new CliUsageError(`invalid int value: '${raw}'`);
  }
  return value;
}

/** Parse a finite floating-point number matching Python `float(value)`. */
export function parseFloatArg(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new CliUsageError(`invalid float value: '${raw}'`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new CliUsageError(`invalid float value: '${raw}'`);
  }
  return value;
}

export function strArg(args: ParsedArgs, key: string, fallback = ""): string {
  const val = args[key];
  return typeof val === "string" ? val : fallback;
}

export function optStrArg(args: ParsedArgs, key: string): string | null {
  const val = args[key];
  return typeof val === "string" ? val : null;
}

export function intArg(args: ParsedArgs, key: string, fallback = 0): number {
  const val = args[key];
  return typeof val === "number" ? val : fallback;
}

export function optIntArg(args: ParsedArgs, key: string): number | null {
  const val = args[key];
  return typeof val === "number" ? val : null;
}

export function floatArg(args: ParsedArgs, key: string, fallback = 0): number {
  const val = args[key];
  return typeof val === "number" ? val : fallback;
}

export function boolArg(args: ParsedArgs, key: string): boolean {
  return Boolean(args[key]);
}

export function optBoolArg(args: ParsedArgs, key: string): boolean | null {
  const val = args[key];
  return typeof val === "boolean" ? val : null;
}

export function strListArg(args: ParsedArgs, key: string): string[] {
  const val = args[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}
