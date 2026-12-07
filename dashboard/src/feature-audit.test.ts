import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

type Entry = {
  page: string;
  title: string;
  feature: string | null;
  removed: string | null;
};

const PAGE_FILES: Record<string, readonly string[]> = {
  overview: ["Overview.tsx"],
  pipeline: ["Pipeline.tsx", "PipelineCoverage.tsx"],
  cache: ["Cache.tsx"],
  cost: ["Cost.tsx"],
  effort: ["Effort.tsx"],
  tools: ["Tools.tsx"],
  friction: ["Friction.tsx"],
  guardrails: ["Guardrails.tsx"],
  verification: ["Verification.tsx"],
  provider: ["Provider.tsx"],
  recurrence: ["Recurrence.tsx"],
  intent: ["Intent.tsx"],
  interventions: ["Interventions.tsx"],
  session: ["Session.tsx"],
};

const UNGUARDED_VIEWS = new Set(["Glossary.tsx"]);

const golden: { decisions: Record<string, string>; titles: Entry[] } =
  await Bun.file(join(import.meta.dir, "feature-audit.titles.json")).json();
const manifest = golden.titles;
const decided = new Set(Object.keys(golden.decisions));

const COMPONENT_TAG = /<(Section|Panel|Kpi)\b[\s\S]*?\/?>/g;
const TITLE_PROP = /\btitle=(?:"([^"]+)"|\{([\s\S]*?)\})/;
const STRING_LITERAL = /"([^"]+)"/g;

export function extractTitles(source: string): {
  titles: Set<string>;
  unresolved: string[];
} {
  const titles = new Set<string>();
  const unresolved: string[] = [];
  for (const match of source.matchAll(COMPONENT_TAG)) {
    const titleMatch = match[0].match(TITLE_PROP);
    if (!titleMatch) continue;
    if (titleMatch[1] !== undefined) {
      titles.add(titleMatch[1]);
      continue;
    }
    const expr = titleMatch[2] ?? "";
    const literals = [...expr.matchAll(STRING_LITERAL)].map((item) => item[1]!);
    if (literals.length === 0) unresolved.push(expr.trim());
    else for (const literal of literals) titles.add(literal);
  }
  return { titles, unresolved };
}

const viewsDir = join(import.meta.dir, "views");

async function loadPageTitles(): Promise<{
  byPage: Map<string, Set<string>>;
  unresolved: string[];
}> {
  const byPage = new Map<string, Set<string>>();
  const unresolved: string[] = [];
  for (const [page, files] of Object.entries(PAGE_FILES)) {
    const pageTitles = new Set<string>();
    for (const file of files) {
      const text = await Bun.file(join(viewsDir, file)).text();
      const extracted = extractTitles(text);
      for (const title of extracted.titles) pageTitles.add(title);
      for (const expr of extracted.unresolved)
        unresolved.push(`${page}/${file}: ${expr}`);
    }
    byPage.set(page, pageTitles);
  }
  return { byPage, unresolved };
}

const { byPage, unresolved } = await loadPageTitles();

describe("feature audit baseline", () => {
  test("every view file is mapped to a page in the audit", async () => {
    const files = (await readdir(viewsDir)).filter(
      (name) => name.endsWith(".tsx") && !name.includes(".test."),
    );
    const mapped = new Set([
      ...Object.values(PAGE_FILES).flat(),
      ...UNGUARDED_VIEWS,
    ]);
    const unmapped = files.filter((file) => !mapped.has(file));
    expect(unmapped).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  test("every audited title is still rendered on its own page, or removed by a decided change", () => {
    const missing = manifest
      .filter((entry) => entry.removed === null)
      .filter((entry) => !byPage.get(entry.page)?.has(entry.title))
      .map(
        (entry) =>
          `${entry.page}: ${entry.title} (${entry.feature ?? "no ID"})`,
      );
    expect(missing).toEqual([]);
  });

  test("every rendered Section, Panel, and Kpi title is tracked in the manifest", () => {
    const tracked = new Map<string, Set<string>>();
    for (const entry of manifest) {
      if (entry.removed !== null) continue;
      const set = tracked.get(entry.page) ?? new Set<string>();
      set.add(entry.title);
      tracked.set(entry.page, set);
    }
    const untracked: string[] = [];
    for (const [page, titles] of byPage) {
      const set = tracked.get(page) ?? new Set<string>();
      for (const title of titles) {
        if (!set.has(title)) untracked.push(`${page}: ${title}`);
      }
    }
    expect(untracked).toEqual([]);
  });

  test("a removal names a decision recorded in the titles file", () => {
    const undecided = manifest.filter(
      (entry) => entry.removed !== null && !decided.has(entry.removed),
    );
    expect(undecided).toEqual([]);
  });

  test("page-scoped extraction catches a generic title removed from one page", () => {
    const withoutGlance = `<Section title="Daily trend"><Panel title="By harness" /></Section>`;
    expect(extractTitles(withoutGlance).titles.has("At a glance")).toBe(false);
    const conditional = `<Section title={shown ? "A" : "B"} />`;
    expect([...extractTitles(conditional).titles]).toEqual(["A", "B"]);
  });
});
