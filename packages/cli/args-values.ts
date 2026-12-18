/**
 * Option lookup, default initialization, and value conversion helpers for CLI parsing.
 */

import { formatUsage } from "./args-help";
import {
  CliUsageError,
  type OptionSpec,
  type ParsedArgs,
  type ParserNode,
} from "./args-types";

const NEGATIVE_NUM_RE = /^-(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export interface OptionLookup {
  readonly spec: OptionSpec;
  readonly negated: boolean;
}

export function isNegativeNumber(token: string): boolean {
  return NEGATIVE_NUM_RE.test(token);
}

export function looksLikeOption(token: string): boolean {
  return (
    token.length > 1 &&
    token.startsWith("-") &&
    token !== "--" &&
    !isNegativeNumber(token)
  );
}

export function usageError(node: ParserNode, detail: string): CliUsageError {
  return new CliUsageError(`${node.prog}: error: ${detail}`, formatUsage(node));
}

function defaultForOption(opt: OptionSpec): unknown {
  if (opt.kind === "flag") return opt.defaultValue ?? false;
  if (opt.kind === "append" || opt.kind === "extend") {
    if (opt.defaultValue === undefined) return [];
    return Array.isArray(opt.defaultValue)
      ? [...opt.defaultValue]
      : opt.defaultValue;
  }
  return opt.defaultValue === undefined ? null : opt.defaultValue;
}

export function initNodeDefaults(node: ParserNode, values: ParsedArgs): void {
  for (const [key, val] of Object.entries(node.defaults)) {
    if (!Object.hasOwn(values, key)) {
      values[key] = val;
    }
  }
  for (const opt of node.options) {
    if (!Object.hasOwn(values, opt.dest)) {
      values[opt.dest] = defaultForOption(opt);
    }
  }
  for (const pos of node.positionals) {
    if (!Object.hasOwn(values, pos.dest)) {
      values[pos.dest] =
        pos.nargs === "*" || pos.nargs === "+"
          ? []
          : pos.defaultValue === undefined
            ? null
            : pos.defaultValue;
    }
  }
}

function matchOptionOnNode(
  node: ParserNode,
  flag: string,
): OptionLookup | null {
  for (const opt of node.options) {
    if (opt.names.includes(flag)) {
      return { spec: opt, negated: false };
    }
    if (opt.kind === "boolean-optional") {
      for (const name of opt.names) {
        if (name.startsWith("--") && flag === `--no-${name.slice(2)}`) {
          return { spec: opt, negated: true };
        }
      }
    }
  }
  return null;
}

export function findOption(
  node: ParserNode,
  flag: string,
): OptionLookup | null {
  let cursor: ParserNode | null = node;
  while (cursor !== null) {
    const matched = matchOptionOnNode(cursor, flag);
    if (matched !== null) return matched;
    cursor = cursor.parent;
  }
  return null;
}

export function convertValue(
  node: ParserNode,
  label: string,
  raw: string,
  spec: Pick<OptionSpec, "choices" | "parse">,
): unknown {
  let converted: unknown = raw;
  if (spec.parse !== undefined) {
    try {
      converted = spec.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw usageError(node, `argument ${label}: ${msg}`);
    }
  }
  if (spec.choices && spec.choices.length > 0) {
    const candidate = String(converted);
    if (!spec.choices.includes(candidate)) {
      const choicesText = spec.choices.map((c) => `'${c}'`).join(", ");
      throw usageError(
        node,
        `argument ${label}: invalid choice: '${candidate}' (choose from ${choicesText})`,
      );
    }
  }
  return converted;
}

export function appendValues(
  values: ParsedArgs,
  dest: string,
  items: readonly unknown[],
): void {
  const existing = values[dest];
  if (Array.isArray(existing)) {
    existing.push(...items);
  } else {
    values[dest] = [...items];
  }
}
