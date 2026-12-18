/**
 * Core argv parsing loop for `ParserNode` command trees (zero-dep Node >=18 ESM).
 */

import { formatHelp } from "./args-help";
import {
  CliHelpRequested,
  type ParsedArgs,
  type ParserNode,
  type PositionalSpec,
} from "./args-types";
import {
  appendValues,
  convertValue,
  findOption,
  initNodeDefaults,
  looksLikeOption,
  usageError,
} from "./args-values";

interface ParseState {
  activeNode: ParserNode;
  readonly activeChain: ParserNode[];
  readonly values: ParsedArgs;
  readonly seenDests: Set<string>;
  readonly rawPositionals: string[];
  cursor: number;
  endOfOptions: boolean;
}

function consumeSingleValue(
  argv: readonly string[],
  state: ParseState,
  flag: string,
  inlineVal: string | null,
): string {
  if (inlineVal !== null) return inlineVal;
  const next = argv[state.cursor + 1];
  if (next === undefined || looksLikeOption(next)) {
    throw usageError(
      state.activeNode,
      `argument ${flag}: expected one argument`,
    );
  }
  state.cursor += 1;
  return next;
}

function consumeExtendValues(
  argv: readonly string[],
  state: ParseState,
  flag: string,
  inlineVal: string | null,
): string[] {
  if (inlineVal !== null) return [inlineVal];
  const collected: string[] = [];
  while (state.cursor + 1 < argv.length) {
    const next = argv[state.cursor + 1]!;
    if (next === "--" || looksLikeOption(next)) break;
    collected.push(next);
    state.cursor += 1;
  }
  if (collected.length === 0) {
    throw usageError(
      state.activeNode,
      `argument ${flag}: expected at least one argument`,
    );
  }
  return collected;
}

function handleOptionToken(
  token: string,
  argv: readonly string[],
  state: ParseState,
): void {
  const eqIdx = token.indexOf("=");
  const flag = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
  const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : null;
  const found = findOption(state.activeNode, flag);
  if (found === null) {
    throw usageError(state.activeNode, `unrecognized arguments: ${token}`);
  }
  const { spec, negated } = found;
  state.seenDests.add(spec.dest);
  if (spec.kind === "flag" || spec.kind === "boolean-optional") {
    if (inlineVal !== null) {
      throw usageError(
        state.activeNode,
        `argument ${flag}: ignored explicit argument '${inlineVal}'`,
      );
    }
    state.values[spec.dest] = !negated;
    return;
  }
  if (spec.kind === "extend") {
    const raws = consumeExtendValues(argv, state, flag, inlineVal);
    const parsed = raws.map((r) =>
      convertValue(state.activeNode, flag, r, spec),
    );
    appendValues(state.values, spec.dest, parsed);
    return;
  }
  const raw = consumeSingleValue(argv, state, flag, inlineVal);
  const converted = convertValue(state.activeNode, flag, raw, spec);
  if (spec.kind === "append") {
    appendValues(state.values, spec.dest, [converted]);
  } else {
    state.values[spec.dest] = converted;
  }
}

function bindOnePositional(
  node: ParserNode,
  pos: PositionalSpec,
  state: ParseState,
  idx: number,
): number {
  const remaining = state.rawPositionals.length - idx;
  if (pos.nargs === "*" || pos.nargs === "+") {
    if (pos.nargs === "+" && remaining === 0) {
      throw usageError(
        node,
        `the following arguments are required: ${pos.name}`,
      );
    }
    state.values[pos.dest] = state.rawPositionals
      .slice(idx)
      .map((raw) => convertValue(node, pos.name, raw, pos));
    return state.rawPositionals.length;
  }
  if (remaining === 0) {
    if (pos.nargs === "?") return idx;
    throw usageError(node, `the following arguments are required: ${pos.name}`);
  }
  state.values[pos.dest] = convertValue(
    node,
    pos.name,
    state.rawPositionals[idx]!,
    pos,
  );
  return idx + 1;
}

function bindPositionals(node: ParserNode, state: ParseState): void {
  let idx = 0;
  for (const pos of node.positionals) {
    idx = bindOnePositional(node, pos, state, idx);
  }
  if (idx < state.rawPositionals.length) {
    const extra = state.rawPositionals.slice(idx).join(" ");
    throw usageError(node, `unrecognized arguments: ${extra}`);
  }
}

function tryEnterSubcommand(token: string, state: ParseState): boolean {
  const subs = state.activeNode.subparsers;
  if (subs === null) return false;
  if (state.rawPositionals.length < state.activeNode.positionals.length) {
    return false;
  }
  const canonical = subs.aliases.get(token) ?? token;
  const child = subs.parsers.get(canonical);
  if (child === undefined) {
    const choices = Array.from(subs.parsers.keys())
      .map((name) => `'${name}'`)
      .join(", ");
    throw usageError(
      state.activeNode,
      `argument ${subs.dest}: invalid choice: '${token}' (choose from ${choices})`,
    );
  }
  bindPositionals(state.activeNode, state);
  state.rawPositionals.length = 0;
  state.values[subs.dest] = canonical;
  state.activeNode = child;
  state.activeChain.push(child);
  initNodeDefaults(child, state.values);
  return true;
}

function validateRequired(state: ParseState): void {
  const active = state.activeNode;
  if (active.subparsers !== null && active.subparsers.required) {
    const dest = active.subparsers.dest;
    if (!Object.hasOwn(state.values, dest) || state.values[dest] == null) {
      throw usageError(active, `the following arguments are required: ${dest}`);
    }
  }
  for (const node of state.activeChain) {
    for (const opt of node.options) {
      if (opt.required && !state.seenDests.has(opt.dest)) {
        const flag = opt.names[0] ?? `--${opt.dest}`;
        throw usageError(
          active,
          `the following arguments are required: ${flag}`,
        );
      }
    }
  }
}

/** Parse `argv` against a `ParserNode` tree, throwing `CliHelpRequested` or `CliUsageError`. */
export function parseNodeArgv(
  root: ParserNode,
  argv: readonly string[],
): ParsedArgs {
  const state: ParseState = {
    activeNode: root,
    activeChain: [root],
    values: {},
    seenDests: new Set(),
    rawPositionals: [],
    cursor: 0,
    endOfOptions: false,
  };
  initNodeDefaults(root, state.values);
  while (state.cursor < argv.length) {
    const token = argv[state.cursor]!;
    if (!state.endOfOptions && (token === "-h" || token === "--help")) {
      throw new CliHelpRequested(formatHelp(state.activeNode));
    }
    if (!state.endOfOptions && token === "--") {
      state.endOfOptions = true;
      state.cursor += 1;
      continue;
    }
    if (!state.endOfOptions && looksLikeOption(token)) {
      handleOptionToken(token, argv, state);
      state.cursor += 1;
      continue;
    }
    if (!tryEnterSubcommand(token, state)) {
      state.rawPositionals.push(token);
    }
    state.cursor += 1;
  }
  bindPositionals(state.activeNode, state);
  validateRequired(state);
  return state.values;
}
