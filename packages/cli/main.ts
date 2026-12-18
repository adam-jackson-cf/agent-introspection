/**
 * CLI executable entrypoint for `agent-introspection` (Node >=18 ESM and Bun).
 *
 * Supports both direct execution (`bun packages/cli/main.ts ...`) and
 * bundled single-file execution (`node dist/agent-introspection.mjs ...`)
 * where embedded assets are hydrated before calling `runEntrypoint`.
 */

import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_INTERNAL, main, type MainOptions } from "./app";
import { formatCliError } from "./app-errors";
import {
  hydrateEmbeddedAssets,
  type EmbeddedAssetBundle,
} from "./bundle-assets";
import { diagnostic } from "./context";

export { hydrateEmbeddedAssets, main, type EmbeddedAssetBundle };

/** Hydrate optional embedded assets, run the CLI, and set `process.exitCode`. */
export async function runEntrypoint(
  argv: readonly string[] = process.argv.slice(2),
  options: {
    readonly assets?: EmbeddedAssetBundle | undefined;
    readonly cli?: MainOptions | undefined;
  } = {},
): Promise<number> {
  if (options.assets !== undefined) {
    hydrateEmbeddedAssets(options.assets);
  }
  try {
    const code = await main(argv, options.cli);
    process.exitCode = code;
    return code;
  } catch (error) {
    diagnostic(formatCliError(error));
    process.exitCode = EXIT_INTERNAL;
    return EXIT_INTERNAL;
  }
}

function isDirectSourceEntry(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  const selfPath = fileURLToPath(import.meta.url);
  if (basename(selfPath) !== "main.ts") return false;
  try {
    return realpathSync(selfPath) === realpathSync(resolve(invoked));
  } catch {
    return resolve(selfPath) === resolve(invoked);
  }
}

if (isDirectSourceEntry()) {
  void runEntrypoint(process.argv.slice(2));
}
