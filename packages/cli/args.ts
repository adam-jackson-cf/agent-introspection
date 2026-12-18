/**
 * Zero-dependency argparse-compatible CLI builder and parser for Node >=18 ESM.
 */

import { formatHelp, formatUsage } from "./args-help";
import { parseNodeArgv } from "./args-parse";
import {
  deriveDest,
  parseFloatArg,
  parseIntArg,
  type OptionKind,
  type OptionSpec,
  type ParsedArgs,
  type ParserNode,
  type PositionalNargs,
  type PositionalSpec,
  type ValueParser,
} from "./args-types";

export { formatHelp, formatUsage } from "./args-help";
export {
  CliHelpRequested,
  CliUsageError,
  CliValidationError,
  EXIT_CONFIG,
  EXIT_CONFLICT,
  EXIT_FACTS,
  EXIT_INTERNAL,
  EXIT_USAGE,
  EXIT_VALIDATION,
  boolArg,
  deriveDest,
  floatArg,
  intArg,
  optBoolArg,
  optIntArg,
  optStrArg,
  parseFloatArg,
  parseIntArg,
  strArg,
  strListArg,
  type OptionKind,
  type OptionSpec,
  type ParsedArgs,
  type ParserNode,
  type PositionalNargs,
  type PositionalSpec,
  type ValueParser,
} from "./args-types";

export interface ParserOptions {
  readonly help?: string | undefined;
  readonly description?: string | undefined;
  readonly aliases?: readonly string[] | undefined;
}

export interface AddOptionConfig {
  readonly dest?: string | undefined;
  readonly kind?: OptionKind | undefined;
  readonly help?: string | undefined;
  readonly metavar?: string | undefined;
  readonly required?: boolean | undefined;
  readonly choices?: readonly string[] | undefined;
  readonly defaultValue?: unknown;
  readonly parse?: ValueParser | undefined;
}

export interface AddPositionalConfig {
  readonly dest?: string | undefined;
  readonly help?: string | undefined;
  readonly metavar?: string | undefined;
  readonly nargs?: PositionalNargs | undefined;
  readonly choices?: readonly string[] | undefined;
  readonly defaultValue?: unknown;
  readonly parse?: ValueParser | undefined;
}

export interface AddSubparsersConfig {
  readonly required?: boolean | undefined;
  readonly help?: string | undefined;
}

/** Builder for registering subcommands on a parent `CommandParser`. */
export class SubparsersBuilder {
  private readonly parentNode: ParserNode;

  constructor(parentNode: ParserNode) {
    this.parentNode = parentNode;
  }

  addParser(name: string, options: ParserOptions = {}): CommandParser {
    const subs = this.parentNode.subparsers;
    if (subs === null) {
      throw new Error("subparsers not initialized");
    }
    const childNode: ParserNode = {
      prog: `${this.parentNode.prog} ${name}`,
      name,
      help: options.help,
      description: options.description,
      parent: this.parentNode,
      options: [],
      positionals: [],
      defaults: {},
      subparsers: null,
    };
    subs.parsers.set(name, childNode);
    for (const alias of options.aliases ?? []) {
      subs.aliases.set(alias, name);
    }
    return new CommandParser(childNode);
  }
}

/** Fluent CLI command parser supporting nested subcommands and inherited options. */
export class CommandParser {
  readonly node: ParserNode;

  constructor(node: ParserNode) {
    this.node = node;
  }

  setDefaults(defaults: Readonly<Record<string, unknown>>): this {
    Object.assign(this.node.defaults, defaults);
    return this;
  }

  addOption(
    names: string | readonly string[],
    config: AddOptionConfig = {},
  ): this {
    const flagList = typeof names === "string" ? [names] : [...names];
    const spec: OptionSpec = {
      names: flagList,
      dest: config.dest ?? deriveDest(flagList),
      kind: config.kind ?? "value",
      help: config.help,
      metavar: config.metavar,
      required: config.required,
      choices: config.choices,
      defaultValue: config.defaultValue,
      parse: config.parse,
    };
    this.node.options.push(spec);
    return this;
  }

  addFlag(
    names: string | readonly string[],
    help?: string,
    dest?: string,
  ): this {
    return this.addOption(names, {
      kind: "flag",
      defaultValue: false,
      help,
      dest,
    });
  }

  addBooleanOptional(
    names: string | readonly string[],
    help?: string,
    dest?: string,
  ): this {
    return this.addOption(names, {
      kind: "boolean-optional",
      defaultValue: null,
      help,
      dest,
    });
  }

  addIntOption(
    names: string | readonly string[],
    config: Omit<AddOptionConfig, "kind" | "parse"> = {},
  ): this {
    return this.addOption(names, {
      ...config,
      kind: "value",
      parse: parseIntArg,
    });
  }

  addFloatOption(
    names: string | readonly string[],
    config: Omit<AddOptionConfig, "kind" | "parse"> = {},
  ): this {
    return this.addOption(names, {
      ...config,
      kind: "value",
      parse: parseFloatArg,
    });
  }

  addAppendOption(
    names: string | readonly string[],
    config: Omit<AddOptionConfig, "kind"> = {},
  ): this {
    return this.addOption(names, { ...config, kind: "append" });
  }

  addExtendOption(
    names: string | readonly string[],
    config: Omit<AddOptionConfig, "kind"> = {},
  ): this {
    return this.addOption(names, { ...config, kind: "extend" });
  }

  addPositional(name: string, config: AddPositionalConfig = {}): this {
    const spec: PositionalSpec = {
      name,
      dest: config.dest ?? name.replaceAll("-", "_"),
      help: config.help,
      metavar: config.metavar,
      nargs: config.nargs ?? "1",
      choices: config.choices,
      defaultValue: config.defaultValue,
      parse: config.parse,
    };
    this.node.positionals.push(spec);
    return this;
  }

  addSubparsers(
    dest: string,
    config: AddSubparsersConfig = {},
  ): SubparsersBuilder {
    this.node.subparsers = {
      dest,
      required: config.required ?? true,
      help: config.help,
      parsers: new Map(),
      aliases: new Map(),
    };
    return new SubparsersBuilder(this.node);
  }

  parse(argv: readonly string[]): ParsedArgs {
    return parseNodeArgv(this.node, argv);
  }

  formatHelp(): string {
    return formatHelp(this.node);
  }

  formatUsage(): string {
    return formatUsage(this.node);
  }
}

/** Create a root `CommandParser` with the given program name. */
export function createParser(
  prog = "agent-introspection",
  options: ParserOptions = {},
): CommandParser {
  const node: ParserNode = {
    prog,
    name: prog,
    help: options.help,
    description: options.description,
    parent: null,
    options: [],
    positionals: [],
    defaults: {},
    subparsers: null,
  };
  return new CommandParser(node);
}
