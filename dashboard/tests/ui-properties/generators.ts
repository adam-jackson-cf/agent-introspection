import { actions } from "@antithesishq/bombadil";
import {
  extract,
  getFingerprint,
  registerCustomAction,
  type ActionTemplate,
  type Fingerprint,
} from "@antithesishq/bombadil/browser";

type Target = { fingerprint: Fingerprint; x: number; y: number };

function visibleCenter(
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

function collectVisible(
  doc: Document,
  win: Window,
  selector: string,
  limit: number,
): Target[] {
  const out: Target[] = [];
  for (const el of doc.querySelectorAll(selector)) {
    if (out.length >= limit) break;
    if (el instanceof HTMLButtonElement && el.disabled) continue;
    const pt = visibleCenter(el.getBoundingClientRect(), win);
    if (!pt) continue;
    out.push({ fingerprint: getFingerprint(el), x: pt.x, y: pt.y });
  }
  return out;
}

const toClicks = (targets: readonly Target[]): ActionTemplate[] =>
  targets.map((t) => ({
    Click: { fingerprint: t.fingerprint, point: { x: t.x, y: t.y } },
  }));

const typeLabelSearch = registerCustomAction(
  "typeLabelSearch",
  async (document, _window, index: number, value: string) => {
    const el = document.querySelectorAll(
      'input[type="search"], main input[type="text"]',
    )[index];
    if (!(el instanceof HTMLInputElement)) return;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  },
);

const navigateChartKey = registerCustomAction(
  "navigateChartKey",
  async (document, _window, key: string) => {
    const chart = document.querySelector<HTMLElement>(
      "main .chart[tabindex], main svg[tabindex]",
    );
    if (!chart) return;
    chart.focus();
    chart.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  },
);

const visitPath = registerCustomAction(
  "visitPath",
  async (_document, window, path: string) => {
    if (
      window.location.pathname +
        window.location.search +
        window.location.hash ===
      path
    )
      return;
    window.location.assign(path);
  },
);

const isReady = extract((state) => {
  const text = state.document.body?.innerText ?? "";
  return (
    !text.includes("Loading the view") && !text.includes("Loading session")
  );
});

const highlightToggleTargets = extract((state) =>
  collectVisible(
    state.document,
    state.window,
    ".highlights-toggle, .highlight-expand-btn, button.highlights-more, button[aria-expanded]",
    8,
  ),
);

const sortHeaderTargets = extract((state) =>
  collectVisible(state.document, state.window, "main th button", 16),
);

const infoPopoverTargets = extract((state) =>
  collectVisible(
    state.document,
    state.window,
    ".panel-info-btn, .info-btn, .guide-btn, button[aria-haspopup]",
    8,
  ),
);

const visibleTableSearchSpecs = extract(
  (state): { index: number; token: string }[] => {
    const inputs = state.document.querySelectorAll(
      'input[type="search"], main input[type="text"]',
    );
    const cellText = Array.from(
      state.document.querySelectorAll("main tbody td"),
    )
      .map((td) => (td.textContent ?? "").trim())
      .find((t) => t.length >= 4 && t.length <= 28 && !/^[\d.,%—-]+$/.test(t));
    const tokens = cellText ? [cellText, ""] : [""];
    const out: { index: number; token: string }[] = [];
    for (let i = 0; i < inputs.length && i < 4; i += 1) {
      const el = inputs[i];
      if (!(el instanceof HTMLInputElement) || el.disabled) continue;
      if (!visibleCenter(el.getBoundingClientRect(), state.window)) continue;
      for (const token of tokens) out.push({ index: i, token });
    }
    return out;
  },
);

const hasFocusableChart = extract(
  (state) =>
    state.document.querySelector(
      "main .chart[tabindex], main svg[tabindex]",
    ) !== null,
);

const DEEP_LINK_PATHS = [
  "/glossary#trend-thresholds",
  "/session",
  "/overview?range=180&bucket_class=code_generation",
  "/safety?range=14&bucket_class=code_generation&window_mode=active",
  "/friction?range=14&bucket_class=all&harness=codex_exec",
  "/models?range=14&bucket_class=code_generation&harness=antigravity-cli",
] as const;

let deepLinkStep = 0;

export const exploreExpandHighlights = actions<ActionTemplate>(() =>
  toClicks(highlightToggleTargets.current),
).when(() => isReady.current);

export const exploreSortHeaders = actions<ActionTemplate>(() =>
  toClicks(sortHeaderTargets.current),
).when(() => isReady.current);

export const exploreDisplayLabelSearch = actions<ActionTemplate>(() =>
  visibleTableSearchSpecs.current.map((s) => typeLabelSearch(s.index, s.token)),
).when(() => isReady.current);

export const exploreInfoPopovers = actions<ActionTemplate>(() =>
  toClicks(infoPopoverTargets.current),
).when(() => isReady.current);

export const exploreKeyboardCharts = actions<ActionTemplate>(() =>
  hasFocusableChart.current
    ? [navigateChartKey("ArrowRight"), navigateChartKey("ArrowLeft")]
    : [],
).when(() => isReady.current);

export const exploreDeepLinksAndEdgeScopes = actions<ActionTemplate>(() => {
  deepLinkStep += 1;
  if (deepLinkStep < 12) return [];
  deepLinkStep = 0;
  return DEEP_LINK_PATHS.map((p) => visitPath(p));
}).when(() => isReady.current);
