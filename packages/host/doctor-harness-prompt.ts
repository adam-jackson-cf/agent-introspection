/**
 * Opt-in prompt-export checks for harness doctor.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { dirname } from "node:path";
import { collectorEndpoint } from "../core/config";
import {
  cliCommand,
  shellPath,
  shownPath,
  shownValue,
} from "./doctor-harness-format";
import {
  check,
  deepEqual,
  type Check,
  type HarnessContext,
  type LoadedFile,
} from "./doctor-harness-types";
import {
  exportContext,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles";

interface PromptSetting {
  readonly item: LoadedFile;
  readonly setting: Setting;
  readonly wanted: SettingValue;
  readonly state: "unset" | "on" | "other";
}

interface PromptFile {
  readonly item: LoadedFile;
  readonly settings: readonly PromptSetting[];
  readonly exporting: boolean;
  readonly differing: readonly PromptSetting[];
}

function buildPromptSetting(
  item: LoadedFile,
  setting: Setting,
  wanted: SettingValue,
): PromptSetting {
  const present = Object.hasOwn(item.table, setting.key);
  const state: "unset" | "on" | "other" = !present
    ? "unset"
    : deepEqual(item.table[setting.key], wanted)
      ? "on"
      : "other";
  return { item, setting, wanted, state };
}

function describePromptSetting(row: PromptSetting, home: string): string {
  const where = `${row.setting.key} in ${shownPath(row.item.path, home)}`;
  if (row.state === "unset") return `${where} not set`;
  const actual = shownValue(row.item.table[row.setting.key]);
  return `${where} is ${actual}, where the profile writes ${shownValue(row.wanted)}`;
}

function collectPromptFiles(
  profile: Profile,
  files: readonly LoadedFile[],
  rendering: Readonly<Record<string, string>>,
): PromptFile[] {
  const result: PromptFile[] = [];
  for (const item of files) {
    if (item.error) continue;
    const settings = profile.settings
      .filter(
        (setting) =>
          setting.group === "prompt_export" && setting.file === item.spec.id,
      )
      .map((setting) =>
        buildPromptSetting(item, setting, setting.render(rendering)),
      );
    if (settings.length === 0) continue;
    result.push({
      item,
      settings,
      exporting: settings[0]!.state === "on",
      differing: settings.filter((row) => row.state !== "on"),
    });
  }
  return result;
}

function promptState(promptFiles: readonly PromptFile[]): string {
  const exporting = promptFiles.filter((file) => file.exporting);
  if (exporting.length === 0) return "off";
  const hasUnset = exporting.some((file) =>
    file.settings.some((row) => row.state === "unset"),
  );
  if (exporting.length < promptFiles.length || hasUnset) return "partly";
  return exporting.some((file) => file.differing.length > 0) ? "by_hand" : "on";
}

function promptConfigureCommand(
  profile: Profile,
  promptFiles: readonly PromptFile[],
  home: string,
  configPath?: string | null,
): string {
  const roots = promptFiles
    .filter(
      (file) => file.differing.length > 0 && file.item.spec.roots === "each",
    )
    .map((file) => ` --root ${shellPath(dirname(file.item.path), home)}`)
    .join("");
  return `\`${cliCommand(`harness configure ${profile.key} --prompt-export${roots}`, configPath)}\``;
}

export function promptExportEnabled(
  profile: Profile,
  files: readonly LoadedFile[],
  context: HarnessContext,
): boolean {
  const rendering = exportContext(profile, collectorEndpoint(context.config));
  const promptFiles = collectPromptFiles(profile, files, rendering);
  if (promptFiles.length > 0 && promptState(promptFiles) !== "off") {
    return true;
  }
  return (
    profile.hookAdapter === "omp" &&
    context.probes.environ["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] === "1"
  );
}

function dedupeStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

export function promptCheck(
  profile: Profile,
  files: readonly LoadedFile[],
  context: HarnessContext,
): Check[] {
  const rendering = exportContext(profile, collectorEndpoint(context.config));
  const promptFiles = collectPromptFiles(profile, files, rendering);
  if (promptFiles.length === 0) return [];
  const state = promptState(promptFiles);
  if (state === "on") {
    return [
      check(
        "prompt_export",
        "pass",
        "on: prompt text is exported for prompt labels",
      ),
    ];
  }
  const home = context.probes.home;
  const differing = promptFiles.flatMap((file) => file.differing);
  const detail = differing
    .map((row) => describePromptSetting(row, home))
    .join("; ");
  const configure = promptConfigureCommand(
    profile,
    promptFiles,
    home,
    context.configPath,
  );
  const writes = dedupeStrings(
    differing.map((row) => `${row.setting.key} to ${shownValue(row.wanted)}`),
  ).join(", ");
  if (state === "partly") {
    const exporting = promptFiles.filter((file) => file.exporting);
    const paths = exporting.map((file) => shownPath(file.item.path, home));
    const where =
      exporting.length < promptFiles.length
        ? `on in ${paths.join(", ")}; `
        : "";
    const switches = exporting
      .map(
        (file, idx) => `${file.settings[0]!.setting.key} from ${paths[idx]!}`,
      )
      .join(", ");
    return [
      check(
        "prompt_export",
        "warn",
        `partly on: ${where}${detail}`,
        `${configure} sets ${writes}; or remove ${switches} to keep prompt export off`,
      ),
    ];
  }
  if (state === "by_hand") {
    return [
      check(
        "prompt_export",
        "info",
        `set by hand: ${detail}`,
        `keep a value you set on purpose; ${configure} would set ${writes}`,
      ),
    ];
  }
  return [
    check(
      "prompt_export",
      "off",
      `off: ${detail}`,
      `optional: ${configure} exports prompt text so \`facts sync\` can label prompts; ` +
        "the facts store keeps only the labels",
    ),
  ];
}
