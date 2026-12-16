export type RectLike = {
  readonly width: number;
  readonly height: number;
};

export type ElementLike = {
  readonly innerText?: string | undefined;
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
  getBoundingClientRect?: (() => RectLike) | undefined;
  querySelectorAll(selector: string): Iterable<ElementLike>;
};

export type DocumentLike = {
  readonly readyState?: string | undefined;
  readonly body?:
    | {
        readonly innerText?: string | undefined;
        readonly textContent?: string | null | undefined;
      }
    | null
    | undefined;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): Iterable<ElementLike>;
};

type PatternRule = {
  readonly label: string;
  readonly pattern: RegExp;
};

const SECRET_RULES: readonly PatternRule[] = [
  { label: "raw Anthropic API key", pattern: /\bsk-ant-[A-Za-z0-9_-]{8,}\b/ },
  {
    label: "raw OpenAI project key",
    pattern: /\bsk-proj-[A-Za-z0-9_-]{8,}\b/,
  },
  { label: "raw GitHub classic token", pattern: /\bghp_[A-Za-z0-9]{12,}\b/ },
  {
    label: "raw GitHub fine-grained PAT",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{12,}\b/,
  },
  { label: "raw AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    label: "raw PEM private key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    label: "raw JWT token",
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?\b/,
  },
  {
    label: "raw Bearer token",
    pattern: /\bBearer [A-Za-z0-9._-]{16,}\b/,
  },
  {
    label: "raw URL credentials",
    pattern: /https?:\/\/[^/\s:@]+:[^/\s@]+@/,
  },
];

const HOME_PATH_RULES: readonly PatternRule[] = [
  {
    label: "raw user home path",
    pattern: /\/(?:Users|home)\/[A-Za-z0-9._-]+\//,
  },
  {
    label: "raw /root/ home path",
    pattern: /(?:^|[\s"'`(=[,:])\/root\//,
  },
];

const BROKEN_RENDERED_VALUE_RE =
  /\b(?:NaN|Infinity|undefined)\b|\[object Object\]/;

const API_ERROR_TEXT_RULES: readonly PatternRule[] = [
  {
    label: "view query failure banner",
    pattern: /Query failed\. Try a shorter range or retry\./,
  },
  {
    label: "error boundary fallback banner",
    pattern: /\bcould not be displayed\./,
  },
  {
    label: "partial dataset load error banner",
    pattern: /\d+\s+of this view's datasets could not be loaded\b/i,
  },
  {
    label: "safety summary unavailable banner",
    pattern: /Safety summary unavailable/,
  },
  {
    label: "unclaimed telemetry load failure banner",
    pattern: /Unclaimed telemetry could not be loaded\./,
  },
  {
    label: "unknown view error banner",
    pattern: /Unknown view[\s\S]{0,80}Select a view from the navigation\./,
  },
  {
    label: "raw ClickHouse query error",
    pattern:
      /\b(?:DB::Exception|MEMORY_LIMIT_EXCEEDED|UNKNOWN_TABLE|UNKNOWN_IDENTIFIER|SYNTAX_ERROR)\b|\bCode:\s*\d+\.\s*DB::|\bCode:\s*241\b/,
  },
];

const OVERVIEW_TAB_ALIASES: Readonly<Record<string, string>> = {
  quality: "failures",
  projects: "failures",
  by_harness: "harnesses",
};

const VISIBLE_TEXT_SELECTORS = [
  "main",
  '[role="dialog"]:not([hidden])',
  "dialog[open]",
  ".aa-filter-popover:not([hidden])",
  ".panel-popover:not([hidden])",
  '[role="tooltip"]',
  "table",
  "svg text",
] as const;

const ERROR_BANNER_SELECTOR =
  '.state-notice[role="alert"], .safety-highlights-error[role="alert"], .range-notice[role="status"]';

function readElementText(el: ElementLike): string {
  const inner = el.innerText;
  if (typeof inner === "string" && inner.length > 0) return inner;
  return el.textContent ?? "";
}

function isRendered(el: ElementLike): boolean {
  if (!el.getBoundingClientRect) return true;
  const rect = el.getBoundingClientRect();
  return rect.width >= 2 && rect.height >= 2;
}

export function collectVisibleDomText(doc: DocumentLike): string {
  const chunks: string[] = [];
  const bodyText = doc.body?.innerText ?? doc.body?.textContent ?? "";
  if (bodyText) chunks.push(bodyText);
  for (const selector of VISIBLE_TEXT_SELECTORS) {
    for (const el of doc.querySelectorAll(selector)) {
      const text = readElementText(el);
      if (text) chunks.push(text);
    }
  }
  return chunks.join("\n");
}

export function findRawSecretOrHomePathLeak(text: string): string {
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(text)) return `${rule.label} leaked in DOM`;
  }
  for (const rule of HOME_PATH_RULES) {
    if (rule.pattern.test(text)) return `${rule.label} leaked in DOM`;
  }
  return "";
}

export function checkDomSecretsAndHomePaths(doc: DocumentLike): string {
  return findRawSecretOrHomePathLeak(collectVisibleDomText(doc));
}

export function findBrokenRenderedValue(text: string): string {
  const match = BROKEN_RENDERED_VALUE_RE.exec(text);
  return match ? `broken rendered literal '${match[0]}' in DOM` : "";
}

export function checkBrokenRenderedValues(doc: DocumentLike): string {
  return findBrokenRenderedValue(collectVisibleDomText(doc));
}

function tabMatchesUrlParam(tab: ElementLike, target: string): boolean {
  const id = tab.getAttribute("id") ?? "";
  if (
    id === target ||
    (id.endsWith(`-tab-${target}`) && !id.includes("-subtab-"))
  ) {
    return true;
  }
  const controls = tab.getAttribute("aria-controls") ?? "";
  if (
    controls.endsWith(`-tabpanel-${target}`) &&
    !controls.includes("-subpanel-")
  ) {
    return true;
  }
  return tab.getAttribute("data-tab") === target;
}

function resolveTabCandidates(rawTab: string, pathname: string): string[] {
  const out = [rawTab];
  if (pathname === "/" || pathname.startsWith("/overview")) {
    const alias = OVERVIEW_TAB_ALIASES[rawTab];
    if (alias && alias !== rawTab) out.push(alias);
  }
  return out;
}

function describeActiveTabs(list: ElementLike): string {
  const active = Array.from(
    list.querySelectorAll('[role="tab"][aria-selected="true"]'),
  );
  if (active.length === 0) return "none";
  return active
    .map((tab) => tab.getAttribute("id") || (tab.textContent ?? "").trim())
    .join(",");
}

function checkTablistMatch(
  list: ElementLike,
  candidates: readonly string[],
  rawTab: string,
): string {
  const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
  const match = tabs.find((tab) =>
    candidates.some((candidate) => tabMatchesUrlParam(tab, candidate)),
  );
  if (!match || match.getAttribute("aria-selected") === "true") return "";
  return `URL ?tab=${rawTab} does not match active tab '${describeActiveTabs(list)}'`;
}

export function checkUrlTabSync(
  search: string,
  doc: DocumentLike,
  pathname = "",
): string {
  const rawTab = new URLSearchParams(search).get("tab")?.trim() ?? "";
  if (!rawTab) return "";
  const candidates = resolveTabCandidates(rawTab, pathname);
  const glossarySearching =
    doc.querySelector(".gl-search-input.is-active") !== null;
  for (const list of doc.querySelectorAll('[role="tablist"]')) {
    if (!isRendered(list)) continue;
    if (
      glossarySearching &&
      list.getAttribute("aria-label") === "Glossary sections"
    ) {
      continue;
    }
    const err = checkTablistMatch(list, candidates, rawTab);
    if (err) return err;
  }
  return "";
}

export function findApiViewErrorBanner(text: string): string {
  for (const rule of API_ERROR_TEXT_RULES) {
    if (rule.pattern.test(text)) return rule.label;
  }
  return "";
}

export function checkApiViewErrorBanners(doc: DocumentLike): string {
  for (const banner of doc.querySelectorAll(ERROR_BANNER_SELECTOR)) {
    if (!isRendered(banner)) continue;
    const text = readElementText(banner).trim();
    if (!text) continue;
    const matched = findApiViewErrorBanner(text);
    if (matched) return matched;
    if (banner.getAttribute("role") === "alert") {
      return `unexpected alert banner: ${text.slice(0, 80)}`;
    }
  }
  return findApiViewErrorBanner(collectVisibleDomText(doc));
}
