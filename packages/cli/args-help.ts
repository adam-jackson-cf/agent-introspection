/**
 * Argparse-style usage line and `--help` formatter for `ParserNode` trees.
 */

import type { OptionSpec, ParserNode, PositionalSpec } from "./args-types";

function formatOptionMetavar(opt: OptionSpec): string {
  if (opt.metavar) return opt.metavar;
  if (opt.choices && opt.choices.length > 0) {
    return `{${opt.choices.join(",")}}`;
  }
  return opt.dest.toUpperCase();
}

function formatOptionUsage(opt: OptionSpec): string {
  const flag = opt.names[0] ?? `--${opt.dest}`;
  if (opt.kind === "flag") {
    return opt.required ? flag : `[${flag}]`;
  }
  if (opt.kind === "boolean-optional") {
    const bare = flag.replace(/^--/, "");
    return `[--${bare} | --no-${bare}]`;
  }
  const mv = formatOptionMetavar(opt);
  const suffix = opt.kind === "extend" ? `${mv} [${mv} ...]` : mv;
  const inner = `${flag} ${suffix}`;
  return opt.required ? inner : `[${inner}]`;
}

function formatPositionalUsage(pos: PositionalSpec): string {
  const label = pos.metavar ?? pos.name;
  if (pos.nargs === "?") return `[${label}]`;
  if (pos.nargs === "*") return `[${label} ...]`;
  if (pos.nargs === "+") return `${label} [${label} ...]`;
  return label;
}

function collectInheritedOptions(node: ParserNode): OptionSpec[] {
  const chain: ParserNode[] = [];
  let cursor: ParserNode | null = node;
  while (cursor !== null) {
    chain.push(cursor);
    cursor = cursor.parent;
  }
  const seen = new Set<string>();
  const merged: OptionSpec[] = [];
  for (const current of chain) {
    for (const opt of current.options) {
      if (!seen.has(opt.dest)) {
        seen.add(opt.dest);
        merged.push(opt);
      }
    }
  }
  return merged;
}

/** Format a single-line usage summary for a parser node. */
export function formatUsage(node: ParserNode): string {
  const parts: string[] = [node.prog, "[-h]"];
  for (const opt of collectInheritedOptions(node)) {
    parts.push(formatOptionUsage(opt));
  }
  for (const pos of node.positionals) {
    parts.push(formatPositionalUsage(pos));
  }
  if (node.subparsers !== null) {
    const names = Array.from(node.subparsers.parsers.keys()).join(",");
    const sub = `{${names}} ...`;
    parts.push(node.subparsers.required ? sub : `[${sub}]`);
  }
  return `usage: ${parts.join(" ")}`;
}

function formatOptionEntry(opt: OptionSpec): [string, string] {
  if (opt.kind === "flag") {
    return [opt.names.join(", "), opt.help ?? ""];
  }
  if (opt.kind === "boolean-optional") {
    const bare = (opt.names[0] ?? `--${opt.dest}`).replace(/^--/, "");
    return [`--${bare}, --no-${bare}`, opt.help ?? ""];
  }
  const mv = formatOptionMetavar(opt);
  const label = opt.names.map((flag) => `${flag} ${mv}`).join(", ");
  return [label, opt.help ?? ""];
}

function formatEntries(entries: readonly [string, string][]): string[] {
  const lines: string[] = [];
  for (const [left, right] of entries) {
    if (!right) {
      lines.push(`  ${left}`);
    } else if (left.length <= 22) {
      lines.push(`  ${left.padEnd(24)}${right}`);
    } else {
      lines.push(`  ${left}`);
      lines.push(`${" ".repeat(26)}${right}`);
    }
  }
  return lines;
}

/** Format complete argparse-style `--help` text for a parser node. */
export function formatHelp(node: ParserNode): string {
  const lines: string[] = [formatUsage(node)];
  if (node.description) {
    lines.push("", node.description);
  }
  if (node.positionals.length > 0) {
    const posEntries: [string, string][] = node.positionals.map((pos) => [
      pos.metavar ?? pos.name,
      pos.help ?? "",
    ]);
    lines.push("", "positional arguments:", ...formatEntries(posEntries));
  }
  if (node.subparsers !== null && node.subparsers.parsers.size > 0) {
    const subEntries: [string, string][] = Array.from(
      node.subparsers.parsers.entries(),
    ).map(([name, child]) => [name, child.help ?? ""]);
    lines.push("", "commands:", ...formatEntries(subEntries));
  }
  const optEntries: [string, string][] = [
    ["-h, --help", "show this help message and exit"],
    ...collectInheritedOptions(node).map(formatOptionEntry),
  ];
  lines.push("", "options:", ...formatEntries(optEntries));
  return `${lines.join("\n")}\n`;
}
