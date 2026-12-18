import {
  type JsonObject,
  type StratifiedCategory,
  type WindowMode,
  isRecord,
} from "./collect_study_plan";

export interface ThemeFlip {
  readonly kind: "theme_state_flip";
  readonly scope: string;
  readonly theme_id: string;
  readonly title: string;
  readonly attributed_state: string;
  readonly unattributed_state: string;
  readonly attributed_route: string;
  readonly unattributed_route: string;
  readonly attributed_recent_rate: unknown;
  readonly unattributed_recent_rate: unknown;
}

export interface DriftFlip {
  readonly kind: "drift_status_flip";
  readonly scope: string;
  readonly model: string;
  readonly harness: string;
  readonly attributed_status: string;
  readonly unattributed_status: string;
}

export type SensitivityFlip = ThemeFlip | DriftFlip;

export interface CaveatEntry {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
  readonly sources: string[];
}

export interface WindowAnchors {
  readonly as_of_pinned: readonly string[];
  readonly current_context_now: readonly string[];
}

export interface StudyDigest {
  readonly schema_version: string;
  readonly window: {
    readonly as_of: string;
    readonly days: number;
    readonly recent_days: number;
    readonly prior_days: number;
    readonly baseline_days: number;
    readonly window_mode: WindowMode;
  };
  readonly window_anchors: WindowAnchors;
  readonly data_caveats: CaveatEntry[];
  readonly sensitivity_flips: SensitivityFlip[];
  readonly preflight: {
    readonly facts_status: JsonObject;
    readonly scope: JsonObject;
  };
  readonly categories: Record<
    StratifiedCategory,
    { readonly summary: JsonObject; readonly themes: JsonObject }
  >;
  readonly sensitivity: {
    readonly code_generation: {
      readonly summary_with_unattributed: JsonObject;
      readonly themes_with_unattributed: JsonObject;
      readonly drift_attributed: JsonObject;
      readonly drift_with_unattributed: JsonObject;
    };
  };
  readonly flagship_buckets: Record<
    string,
    {
      readonly summary: JsonObject;
      readonly themes: JsonObject;
      readonly drift: JsonObject;
    }
  >;
  readonly error_clusters: JsonObject;
  readonly stderr_notes: Record<string, string>;
}

function asStringOr(value: unknown, fallback: string): string {
  return value ? String(value) : fallback;
}

function indexThemesById(items: readonly unknown[]): Map<string, JsonObject> {
  const byId = new Map<string, JsonObject>();
  for (const item of items) {
    if (isRecord(item) && item["theme_id"]) {
      byId.set(String(item["theme_id"]), item);
    }
  }
  return byId;
}

function buildThemeFlip(
  themeId: string,
  left: JsonObject,
  right: JsonObject,
  scopeLabel: string,
): ThemeFlip | null {
  const leftState = asStringOr(left["state"], "missing");
  const rightState = asStringOr(right["state"], "missing");
  const leftRoute = asStringOr(left["priority_route"], "");
  const rightRoute = asStringOr(right["priority_route"], "");
  if (leftState === rightState && leftRoute === rightRoute) return null;
  return {
    kind: "theme_state_flip",
    scope: scopeLabel,
    theme_id: themeId,
    title: asStringOr(left["title"] || right["title"], themeId),
    attributed_state: leftState,
    unattributed_state: rightState,
    attributed_route: leftRoute,
    unattributed_route: rightRoute,
    attributed_recent_rate: left["recent_rate"] ?? null,
    unattributed_recent_rate: right["recent_rate"] ?? null,
  };
}

export function detectThemeFlips(
  attributedThemes: JsonObject,
  unattributedThemes: JsonObject,
  scopeLabel = "code_generation",
): ThemeFlip[] {
  const attrItems = attributedThemes["portfolio_theme_health"];
  const unattrItems = unattributedThemes["portfolio_theme_health"];
  if (!Array.isArray(attrItems) || !Array.isArray(unattrItems)) return [];
  const attrById = indexThemesById(attrItems);
  const unattrById = indexThemesById(unattrItems);
  const ids = Array.from(
    new Set([...attrById.keys(), ...unattrById.keys()]),
  ).toSorted();
  const flips: ThemeFlip[] = [];
  for (const themeId of ids) {
    const flip = buildThemeFlip(
      themeId,
      attrById.get(themeId) ?? {},
      unattrById.get(themeId) ?? {},
      scopeLabel,
    );
    if (flip !== null) flips.push(flip);
  }
  return flips;
}

function indexDriftModels(
  items: readonly unknown[],
): Map<string, { model: string; harness: string; record: JsonObject }> {
  const byKey = new Map<
    string,
    { model: string; harness: string; record: JsonObject }
  >();
  for (const item of items) {
    if (!isRecord(item)) continue;
    const model = asStringOr(item["model"], "");
    const harness = asStringOr(item["harness"], "");
    byKey.set(JSON.stringify([model, harness]), {
      model,
      harness,
      record: item,
    });
  }
  return byKey;
}

function compareModelHarness(
  a: readonly [string, string],
  b: readonly [string, string],
): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return 0;
}

export function detectDriftFlips(
  attributedDrift: JsonObject,
  unattributedDrift: JsonObject,
  scopeLabel = "code_generation",
): DriftFlip[] {
  const attrModels = attributedDrift["models"];
  const unattrModels = unattributedDrift["models"];
  if (!Array.isArray(attrModels) || !Array.isArray(unattrModels)) return [];
  const attrMap = indexDriftModels(attrModels);
  const unattrMap = indexDriftModels(unattrModels);
  const keys = Array.from(new Set([...attrMap.keys(), ...unattrMap.keys()]))
    .map((key) => {
      const entry = attrMap.get(key) ?? unattrMap.get(key);
      return {
        key,
        pair: [entry?.model ?? "", entry?.harness ?? ""] as const,
      };
    })
    .toSorted((a, b) => compareModelHarness(a.pair, b.pair));
  const flips: DriftFlip[] = [];
  for (const { key, pair } of keys) {
    const leftStatus = asStringOr(attrMap.get(key)?.record["status"], "absent");
    const rightStatus = asStringOr(
      unattrMap.get(key)?.record["status"],
      "absent",
    );
    if (leftStatus !== rightStatus) {
      flips.push({
        kind: "drift_status_flip",
        scope: scopeLabel,
        model: pair[0],
        harness: pair[1],
        attributed_status: leftStatus,
        unattributed_status: rightStatus,
      });
    }
  }
  return flips;
}

function mergeCaveatItem(
  merged: Map<string, CaveatEntry>,
  source: string,
  item: unknown,
): void {
  if (!isRecord(item)) return;
  const code = asStringOr(item["code"], "caveat");
  const message = asStringOr(item["message"], "").trim();
  if (!message) return;
  const key = JSON.stringify([code, message]);
  const existing = merged.get(key);
  if (!existing) {
    merged.set(key, {
      code,
      severity: asStringOr(item["severity"], "warning"),
      message,
      sources: [source],
    });
  } else if (!existing.sources.includes(source)) {
    existing.sources.push(source);
  }
}

export function collectCaveats(
  payloads: Readonly<Record<string, JsonObject>>,
): CaveatEntry[] {
  const merged = new Map<string, CaveatEntry>();
  for (const [source, payload] of Object.entries(payloads)) {
    const raw = payload["data_caveats"];
    if (!Array.isArray(raw)) continue;
    for (const item of raw) {
      mergeCaveatItem(merged, source, item);
    }
  }
  return Array.from(merged.values());
}

export function classifyWindowAnchors(
  plan: Readonly<Record<string, readonly string[]>>,
): WindowAnchors {
  const pinned: string[] = [];
  const currentNow: string[] = [];
  for (const [key, cmd] of Object.entries(plan)) {
    if (cmd.includes("--as-of")) {
      pinned.push(key);
    } else if (key !== "facts_status") {
      currentNow.push(key);
    }
  }
  return {
    as_of_pinned: pinned.toSorted(),
    current_context_now: currentNow.toSorted(),
  };
}

export function buildWindowAnchorCaveats(
  asOf: string,
  anchors: WindowAnchors,
  todayUtc = new Date().toISOString().slice(0, 10),
): CaveatEntry[] {
  if (asOf === todayUtc || anchors.current_context_now.length === 0) {
    return [];
  }
  return [
    {
      code: "current_context_now_anchor",
      severity: "warning",
      message:
        `diagnose themes commands are pinned to --as-of ${asOf}, whereas summary, ` +
        `drift, and error_clusters run against current now()-anchored windows (${todayUtc}).`,
      sources: [...anchors.current_context_now],
    },
  ];
}

export function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonKeys(item));
  }
  if (!isRecord(value)) return value;
  const sorted: JsonObject = {};
  for (const key of Object.keys(value).toSorted()) {
    sorted[key] = sortJsonKeys(value[key]);
  }
  return sorted;
}
