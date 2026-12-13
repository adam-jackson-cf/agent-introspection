import { actions, always, eventually, weighted } from "@antithesishq/bombadil";
import {
  extract,
  getFingerprint,
  registerCustomAction,
  type ActionTemplate,
  type Fingerprint,
} from "@antithesishq/bombadil/browser";
import {
  back,
  clicks,
  forward,
  reload,
  scroll,
} from "@antithesishq/bombadil/browser/defaults/actions";
import {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
};

const HOME_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
const RAW_DB_ERROR_RE =
  /\b(?:DB::Exception|MEMORY_LIMIT_EXCEEDED|UNKNOWN_TABLE|Code:\s*241)\b|\b(?:NaN|Infinity)%/;
const LEGACY_AE19_RE = /\bAE-19\b/;
const RAW_THEME_ID_RE = /\bTH-(?:0[1-9]|1[0-5])\b/;
const BROKEN_SVG_COORD_RE = /\b(?:NaN|Infinity)\b/;

const SEARCH_TOKENS = ["bash", "claude", "omp", "env", "synth", ""] as const;
const VIEWPORTS: readonly [number, number][] = [
  [1024, 900],
  [1440, 900],
];

const SVG_ATTRS = [
  "d",
  "cx",
  "cy",
  "r",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "width",
  "height",
  "points",
  "transform",
] as const;

type ClickTarget = {
  key: string;
  fingerprint: Fingerprint;
  x: number;
  y: number;
};

type SelectChoice = {
  key: string;
  index: number;
  value: string;
};

function visiblePoint(
  rect: DOMRect,
  win: Window,
): { x: number; y: number } | null {
  const left = Math.max(0, rect.left);
  const right = Math.min(win.innerWidth, rect.right);
  const top = Math.max(0, rect.top);
  const bottom = Math.min(win.innerHeight, rect.bottom);
  if (right - left < 4 || bottom - top < 4) return null;
  return {
    x: Math.round((left + right) / 2),
    y: Math.round((top + bottom) / 2),
  };
}

function targetKey(el: Element, pathname: string): string {
  const href = el.getAttribute("href");
  if (href) return href.split("?")[0] ?? href;
  const id = el.getAttribute("id");
  const label = (el.textContent ?? "").trim().slice(0, 40);
  return `${pathname}::${id || label}`;
}

function collectClickTargets(
  doc: Document,
  win: Window,
  selector: string,
  limit = 24,
): ClickTarget[] {
  const out: ClickTarget[] = [];
  const pathname = win.location.pathname;
  for (const el of doc.querySelectorAll(selector)) {
    if (out.length >= limit) break;
    if (el instanceof HTMLButtonElement && el.disabled) continue;
    const pt = visiblePoint(el.getBoundingClientRect(), win);
    if (!pt) continue;
    out.push({
      key: targetKey(el, pathname),
      fingerprint: getFingerprint(el),
      x: pt.x,
      y: pt.y,
    });
  }
  return out;
}

const toClickTemplates = (targets: readonly ClickTarget[]): ActionTemplate[] =>
  targets.map((target) => ({
    Click: {
      fingerprint: target.fingerprint,
      point: { x: target.x, y: target.y },
    },
  }));

const selectOption = registerCustomAction(
  "selectOption",
  async (document, _window, index: number, value: string) => {
    const el = document.querySelectorAll("select")[index];
    if (!(el instanceof HTMLSelectElement)) return;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  },
);

const typeSearch = registerCustomAction(
  "typeSearch",
  async (document, _window, index: number, value: string) => {
    const el = document.querySelectorAll(
      'input[type="search"], main input[type="text"]',
    )[index];
    if (!(el instanceof HTMLInputElement)) return;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  },
);

const bodyText = extract((state) => state.document.body?.innerText ?? "");

const currentLocationKey = extract((state) => {
  const path = state.window.location.pathname;
  const activeTabs = Array.from(
    state.document.querySelectorAll('[role="tab"][aria-selected="true"]'),
  )
    .map((el) => (el.textContent ?? "").trim().slice(0, 40))
    .join("|");
  return { path, activeTabs };
});

const isLoadingView = extract((state) => {
  const text = state.document.body?.innerText ?? "";
  return text.includes("Loading the view") || text.includes("Loading session");
});

const hasMainShell = extract((state) => {
  if (state.document.readyState !== "complete") return true;
  const main = state.document.querySelector("main");
  const heading = state.document.querySelector("h1");
  return (
    main !== null &&
    heading !== null &&
    (heading.textContent ?? "").trim().length > 0 &&
    (main.textContent ?? "").trim().length > 0
  );
});

const horizontalOverflowPx = extract((state) => {
  const root = state.document.documentElement;
  if (!root) return 0;
  return Math.max(0, Math.round(root.scrollWidth - state.window.innerWidth));
});

const hasBrokenSvgCoords = extract((state) => {
  const elements = state.document.querySelectorAll(
    "svg path, svg circle, svg rect, svg line, svg polygon, svg text",
  );
  for (const el of elements) {
    for (const attr of SVG_ATTRS) {
      const value = el.getAttribute(attr);
      if (value !== null && BROKEN_SVG_COORD_RE.test(value)) return true;
    }
  }
  return false;
});

const topbarOverflowIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  const bar = state.document.querySelector(".topbar");
  if (!bar) return "";
  const barRect = bar.getBoundingClientRect();
  if (barRect.height > 66)
    return `topbar height ${Math.round(barRect.height)}px`;
  const right = bar.querySelector(".topbar-right");
  if (!right) return "";
  const rightRect = right.getBoundingClientRect();
  if (rightRect.right > state.window.innerWidth + 2) {
    return `topbar-right exceeds viewport by ${Math.round(rightRect.right - state.window.innerWidth)}px`;
  }
  return "";
});

const clippedPopoverIssue = extract((state) => {
  const popovers = state.document.querySelectorAll(
    ".aa-filter-popover:not([hidden]), .panel-popover:not([hidden])",
  );
  for (const pop of popovers) {
    const rect = pop.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (rect.left < -2 || rect.right > state.window.innerWidth + 2) {
      return `popover horizontal clip [${Math.round(rect.left)}, ${Math.round(rect.right)}] in ${state.window.innerWidth}px`;
    }
  }
  return "";
});

const unwrappedTableOverflowIssue = extract((state) => {
  const main = state.document.querySelector("main");
  if (!main) return "";
  const mainRight = main.getBoundingClientRect().right;
  for (const table of main.querySelectorAll("table")) {
    const rect = table.getBoundingClientRect();
    if (rect.width < 2 || rect.right <= mainRight + 4) continue;
    let cur = table.parentElement;
    let hasScroller = false;
    while (cur && cur !== main) {
      const ox = state.window.getComputedStyle(cur).overflowX;
      if (ox === "auto" || ox === "scroll") {
        hasScroller = true;
        break;
      }
      cur = cur.parentElement;
    }
    if (!hasScroller) {
      return `table overflows main by ${Math.round(rect.right - mainRight)}px without scroll wrapper`;
    }
  }
  return "";
});

const brokenTablistIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  const glossarySearching =
    state.document.querySelector(".gl-search-input.is-active") !== null;
  for (const list of state.document.querySelectorAll('[role="tablist"]')) {
    const rect = list.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const tabs = list.querySelectorAll('[role="tab"]');
    if (tabs.length === 0) continue;
    const active = list.querySelectorAll('[role="tab"][aria-selected="true"]');
    if (
      glossarySearching &&
      list.getAttribute("aria-label") === "Glossary sections" &&
      active.length === 0
    ) {
      continue;
    }
    if (active.length !== 1) {
      return `tablist has ${active.length} active tabs (expected 1)`;
    }
  }
  return "";
});

// Filter out already-selected tabs and active nav links so steps aren't wasted on no-ops.
const inactiveTabTargets = extract((state) =>
  collectClickTargets(
    state.document,
    state.window,
    '[role="tab"][aria-selected="false"]',
    20,
  ),
);

const sessionLinkTargets = extract((state) =>
  collectClickTargets(
    state.document,
    state.window,
    'main a[href^="/session"]',
    12,
  ),
);

const deepInteractionTargets = extract((state) =>
  collectClickTargets(
    state.document,
    state.window,
    [
      "main button[aria-expanded]",
      "main summary",
      "main .panel-action-btn",
      "main .highlight-tag-btn",
      "main th button",
      'main a[href*="/pipeline/coverage"]',
      ".aa-filter-trigger",
      ".aa-filter-done",
      ".aa-filter-reset",
    ].join(", "),
    24,
  ),
);

const navTargets = extract((state) =>
  collectClickTargets(
    state.document,
    state.window,
    [
      ".stage-tab:not(.active)",
      ".nav:not(.active)",
      ".aa-range-group button:not(.active)",
      ".filter-clear",
      ".head-action-link",
    ].join(", "),
    20,
  ),
);

const visibleSelectChoices = extract((state): SelectChoice[] => {
  const popoverChoices: SelectChoice[] = [];
  const pageChoices: SelectChoice[] = [];
  const selects = state.document.querySelectorAll("select");
  const path = state.window.location.pathname;
  for (let index = 0; index < selects.length; index += 1) {
    const el = selects[index];
    if (!(el instanceof HTMLSelectElement) || el.disabled) continue;
    if (!visiblePoint(el.getBoundingClientRect(), state.window)) continue;
    const inPopover = el.closest(".aa-filter-popover:not([hidden])") !== null;
    const target = inPopover ? popoverChoices : pageChoices;
    const options = Array.from(el.options)
      .filter((opt) => !opt.disabled && opt.value !== el.value)
      .slice(0, 5);
    for (const opt of options) {
      target.push({
        key: `${path}#${index}=${opt.value}`,
        index,
        value: opt.value,
      });
    }
  }
  return [...popoverChoices, ...pageChoices].slice(0, 24);
});

const visibleSearchIndices = extract((state): number[] => {
  const out: number[] = [];
  const inputs = state.document.querySelectorAll(
    'input[type="search"], main input[type="text"]',
  );
  for (let index = 0; index < inputs.length; index += 1) {
    const el = inputs[index];
    if (!(el instanceof HTMLInputElement) || el.disabled) continue;
    if (!visiblePoint(el.getBoundingClientRect(), state.window)) continue;
    out.push(index);
  }
  return out.slice(0, 6);
});

const currentViewportWidth = extract((state) => state.window.innerWidth);

const visitedPaths = new Set<string>();
const visitedTabs = new Set<string>();
const visitedSelects = new Set<string>();

function recordCurrentLocation(): void {
  const { path, activeTabs } = currentLocationKey.current;
  visitedPaths.add(path);
  if (activeTabs) {
    for (const tab of activeTabs.split("|")) {
      visitedTabs.add(`${path}::${tab}`);
    }
  }
}

function preferNovelTargets(
  targets: readonly ClickTarget[],
  visited: Set<string>,
): ActionTemplate[] {
  const novel = targets.filter((t) => !visited.has(t.key));
  const chosen = novel.length > 0 ? novel : targets;
  return toClickTemplates(chosen);
}

const isReady = () => !isLoadingView.current;

// Export focused, independent generators so `--swarm` can randomly compose subsets
// across parallel workers while non-swarm runs explore all of them smoothly.
export const waitWhileLoading = actions<ActionTemplate>(() => ["Wait"]).when(
  isLoadingView,
);

export const exploreTabs = actions<ActionTemplate>(() => {
  recordCurrentLocation();
  return preferNovelTargets(inactiveTabTargets.current, visitedTabs);
}).when(isReady);

export const exploreNavigation = actions<ActionTemplate>(() => {
  recordCurrentLocation();
  return preferNovelTargets(navTargets.current, visitedPaths);
}).when(isReady);

export const exploreSessionDrilldowns = actions<ActionTemplate>(() =>
  toClickTemplates(sessionLinkTargets.current),
).when(isReady);

export const exploreDeepControls = actions<ActionTemplate>(() =>
  toClickTemplates(deepInteractionTargets.current),
).when(isReady);

export const exploreSelects = actions<ActionTemplate>(() => {
  const all = visibleSelectChoices.current;
  const novel = all.filter((c) => !visitedSelects.has(c.key));
  const pool = novel.length > 0 ? novel : all;
  for (const choice of pool.slice(0, 2)) {
    visitedSelects.add(choice.key);
  }
  return pool.map((c) => selectOption(c.index, c.value));
}).when(isReady);

export const exploreSearch = actions<ActionTemplate>(() => {
  const templates: ActionTemplate[] = [];
  for (const index of visibleSearchIndices.current) {
    for (const token of SEARCH_TOKENS) {
      templates.push(typeSearch(index, token));
    }
  }
  return templates;
}).when(isReady);

let stepsSinceViewportFlip = 0;

export const exploreViewports = actions<ActionTemplate>(() => {
  stepsSinceViewportFlip += 1;
  if (stepsSinceViewportFlip < 8) return [];
  stepsSinceViewportFlip = 0;
  return VIEWPORTS.filter(
    ([w]) => Math.abs(w - currentViewportWidth.current) > 40,
  ).map(([width, height]) => ({ SetViewport: { width, height } }));
}).when(isReady);

export const exploreFallback = weighted<ActionTemplate>([
  [3, clicks],
  [2, scroll],
  [1, back],
  [1, forward],
  [1, reload],
]).when(isReady);

export const noLeakedHomePaths = always(
  () => !HOME_PATH_RE.test(bodyText.current),
);

export const noRawDbExceptions = always(
  () => !RAW_DB_ERROR_RE.test(bodyText.current),
);

export const noLegacyAe19Label = always(
  () => !LEGACY_AE19_RE.test(bodyText.current),
);

export const noRawInternalThemeIds = always(
  () => !RAW_THEME_ID_RE.test(bodyText.current),
);

export const noHorizontalOverflow = always(
  () => horizontalOverflowPx.current <= 2,
);

export const noBrokenSvgCoords = always(() => !hasBrokenSvgCoords.current);

export const noTopbarOverflowOrWrap = always(
  () => topbarOverflowIssue.current === "",
);

export const noClippedOrOffscreenPopovers = always(
  () => clippedPopoverIssue.current === "",
);

export const noUnwrappedTableOverflow = always(
  () => unwrappedTableOverflowIssue.current === "",
);

export const noBlankScreen = always(() => hasMainShell.current);

export const tablistHasActiveTab = always(
  () => brokenTablistIssue.current === "",
);

export const loadingEventuallySettles = always(
  () =>
    !isLoadingView.current ||
    eventually(() => !isLoadingView.current).within(25, "seconds"),
);
