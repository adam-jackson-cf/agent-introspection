import {
  HARNESSES,
  type Harness,
  type HiddenSignal,
  type Registry,
} from "./contracts";

const EMITTED = new Set(["aligned", "differs"]);

export const enabledHarnesses = (
  registry: Pick<Registry, "harnesses">,
): Harness[] =>
  HARNESSES.filter((harness) =>
    registry.harnesses.some(
      (entry) => entry.harness === harness && Number(entry.enabled) === 1,
    ),
  );

function unemittedByNote(entries: Registry["support"]): Map<string, string[]> {
  const byNote = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.alignment !== "not emitted") continue;
    byNote.set(entry.note, [
      ...(byNote.get(entry.note) ?? []),
      entry.harness_label,
    ]);
  }
  return byNote;
}

export function hiddenSignals(
  registry: Pick<Registry, "signals" | "support" | "harnesses">,
): HiddenSignal[] {
  const enabled = new Set<string>(enabledHarnesses(registry));
  const hidden: HiddenSignal[] = [];
  for (const signal of registry.signals) {
    if (signal.scope !== "harness") continue;
    const enabledEntries = registry.support.filter(
      (entry) => entry.signal === signal.signal && enabled.has(entry.harness),
    );
    if (enabledEntries.some((entry) => EMITTED.has(entry.alignment))) continue;
    for (const [note, labels] of unemittedByNote(enabledEntries))
      hidden.push({
        signal: signal.signal,
        view: signal.view,
        title: signal.title,
        missing: labels.join(", "),
        note,
      });
  }
  return hidden;
}

export const isHidden = (
  registry: Pick<Registry, "hidden">,
  signal: string,
): boolean => registry.hidden.some((entry) => entry.signal === signal);
