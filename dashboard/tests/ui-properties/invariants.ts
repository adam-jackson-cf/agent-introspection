import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import {
  checkApiViewErrorBanners,
  checkBrokenRenderedValues,
  checkDomSecretsAndHomePaths,
  checkUrlTabSync,
} from "./invariant-checks.ts";

const CALENDAR_COPY_RE =
  /\b(?:Prior 42d|prior 42-day|14d vs\.? 42d|Trailing 14d)\b/;
const RAW_DATASET_BANNER_RE =
  /could not be loaded \([^)]*(?:theme_pockets|theme_health|mcp_connections|delegation_summary|hook_executions)[^)]*\)/i;
const BOGUS_CHAR_SCALE_RE = /Context size \(0[–-]1 chars\)/;
const DUPLICATE_TASKS_RE = /(\d[\d,]* tasks),\s*\1/;
const UNAVAIL_ZERO_SCOPE_RE = /Scope:\s*0 of [1-9]/;
const OTHER_ROW_RE = /^(?:Other|Minor categories)\s*\(\d+\)/;

function overlapPx(a: DOMRect, b: DOMRect): number {
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return ox > 2 && oy > 2 ? Math.min(ox, oy) : 0;
}

function visibleRect(el: Element): DOMRect | null {
  const r = el.getBoundingClientRect();
  return r.width >= 2 && r.height >= 2 ? r : null;
}

function allowsSidewaysScroll(el: Element, win: Window): boolean {
  return /^(?:auto|scroll)$/.test(win.getComputedStyle(el).overflowX);
}

function hasHorizontalScroller(
  el: Element,
  stop: Element,
  win: Window,
): boolean {
  let cur = el.parentElement;
  while (cur && cur !== stop) {
    if (allowsSidewaysScroll(cur, win)) return true;
    cur = cur.parentElement;
  }
  return false;
}

const desktopSidewaysScrollIssue = extract((state) => {
  if (state.window.innerWidth < 1024) return "";
  for (const el of state.document.querySelectorAll("main *")) {
    const hiddenPx = el.scrollWidth - el.clientWidth;
    if (hiddenPx > 0 && allowsSidewaysScroll(el, state.window))
      return `'${el.className}' scrolls sideways by ${hiddenPx}px`;
  }
  return "";
});

function checkTopbarOverlap(doc: Document): string {
  const left = doc.querySelector(".topbar-left");
  if (!left) return "";
  const rects = Array.from(left.children)
    .map((el) => visibleRect(el))
    .filter((r): r is DOMRect => r !== null);
  for (let i = 1; i < rects.length; i += 1) {
    const prev = rects[i - 1]!;
    const cur = rects[i]!;
    if (overlapPx(prev, cur) > 3) {
      return `topbar sibling overlap ${Math.round(prev.right - cur.left)}px`;
    }
  }
  return "";
}

function checkHeaderOverlap(doc: Document): string {
  for (const row of doc.querySelectorAll("main thead tr")) {
    const ths = Array.from(row.querySelectorAll("th"))
      .map((el) => visibleRect(el))
      .filter((r): r is DOMRect => r !== null);
    for (let i = 1; i < ths.length; i += 1) {
      const prev = ths[i - 1]!;
      const cur = ths[i]!;
      if (overlapPx(prev, cur) > 3) {
        return `table header overlap ${Math.round(prev.right - cur.left)}px`;
      }
    }
  }
  return "";
}

const siblingOverlapIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  return (
    checkTopbarOverlap(state.document) || checkHeaderOverlap(state.document)
  );
});

const cardOverflowIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  for (const card of state.document.querySelectorAll(
    "main .card, main .panel",
  )) {
    const cardRect = visibleRect(card);
    if (!cardRect) continue;
    for (const el of card.querySelectorAll("a, button")) {
      const r = visibleRect(el);
      if (!r || r.right <= cardRect.right + 4) continue;
      if (!hasHorizontalScroller(el, card, state.window)) {
        return `control overflows card by ${Math.round(r.right - cardRect.right)}px`;
      }
    }
  }
  return "";
});

function isClippedByAncestor(el: Element, win: Window): boolean {
  const r = visibleRect(el);
  if (!r) return true;
  let cur = el.parentElement;
  while (cur && cur !== win.document.body) {
    const style = win.getComputedStyle(cur);
    if (style.overflow === "hidden" || style.overflowY === "hidden") {
      const pr = cur.getBoundingClientRect();
      if (r.bottom > pr.bottom + 2 || r.top < pr.top - 2) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function checkPopoverHeights(doc: Document, win: Window): string {
  const maxAllowed = Math.max(560, Math.round(win.innerHeight * 0.75));
  for (const pop of doc.querySelectorAll(
    ".aa-filter-popover:not([hidden]), .panel-popover:not([hidden])",
  )) {
    const r = visibleRect(pop);
    if (!r) continue;
    if (r.height > maxAllowed) {
      return `unbounded popover height ${Math.round(r.height)}px (max ${maxAllowed}px)`;
    }
    const oy = win.getComputedStyle(pop).overflowY;
    if (
      pop.scrollHeight > pop.clientHeight + 4 &&
      (oy === "hidden" || oy === "clip")
    ) {
      return `popover content clipped (${pop.scrollHeight}px > ${pop.clientHeight}px) with overflow-y: ${oy}`;
    }
  }
  return "";
}

function checkVisibleTooltips(doc: Document, win: Window): string {
  for (const tip of doc.querySelectorAll('[role="tooltip"]')) {
    const style = win.getComputedStyle(tip);
    if (Number(style.opacity) < 0.5 || style.visibility === "hidden") continue;
    if (isClippedByAncestor(tip, win)) {
      return "visible tooltip clipped by overflow:hidden ancestor";
    }
  }
  return "";
}

const verticalPopoverOrTooltipIssue = extract(
  (state) =>
    checkPopoverHeights(state.document, state.window) ||
    checkVisibleTooltips(state.document, state.window),
);

function checkDuplicateYAxisTicks(svg: Element): string {
  const byX = new Map<number, string[]>();
  for (const el of svg.querySelectorAll("text.axis-tick, text.tick")) {
    const label = (el.textContent ?? "").trim();
    if (!label) continue;
    const x = Math.round(el.getBoundingClientRect().left / 12);
    const list = byX.get(x) ?? [];
    list.push(label);
    byX.set(x, list);
  }
  for (const ticks of byX.values()) {
    for (let i = 1; i < ticks.length; i += 1) {
      if (ticks[i] === ticks[i - 1])
        return `duplicate SVG axis tick '${ticks[i]}'`;
    }
  }
  return "";
}

function checkSvgTextClip(svg: Element, svgRect: DOMRect, win: Window): string {
  if (win.getComputedStyle(svg).overflow === "visible") return "";
  for (const text of svg.querySelectorAll("text")) {
    const r = visibleRect(text);
    if (r && (r.left < svgRect.left - 4 || r.right > svgRect.right + 4)) {
      return `SVG text '${(text.textContent ?? "").trim().slice(0, 20)}' clips SVG bounds`;
    }
  }
  return "";
}

const svgTextIntegrityIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  for (const svg of state.document.querySelectorAll("main svg")) {
    const svgRect = visibleRect(svg);
    if (!svgRect) continue;
    const err =
      checkDuplicateYAxisTicks(svg) ||
      checkSvgTextClip(svg, svgRect, state.window);
    if (err) return err;
  }
  return "";
});

const activeModeCopyIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  const params = new URLSearchParams(state.window.location.search);
  if (params.get("window_mode") !== "active") return "";
  const main = state.document.querySelector("main");
  const text = main?.textContent ?? "";
  const match = CALENDAR_COPY_RE.exec(text);
  return match ? `active window_mode leaked calendar copy '${match[0]}'` : "";
});

function isBlankCell(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "" || trimmed === "—" || trimmed === "-";
}

function checkAscendingNulls(table: Element): string {
  const headers = Array.from(table.querySelectorAll("thead th"));
  const colIdx = headers.findIndex(
    (th) =>
      th.getAttribute("aria-sort") === "ascending" &&
      th.classList.contains("num"),
  );
  if (colIdx < 0) return "";
  let seenBlank = false;
  for (const tr of table.querySelectorAll("tbody tr")) {
    const cell = tr.querySelectorAll("td")[colIdx];
    if (!cell) continue;
    const blank = isBlankCell(cell.textContent ?? "");
    if (blank) seenBlank = true;
    else if (seenBlank)
      return "blank cell sorted above numeric value on ascending sort";
  }
  return "";
}

function checkOtherRowPinnedLast(table: Element): string {
  const rows = Array.from(table.querySelectorAll("tbody tr"));
  for (let i = 0; i < rows.length - 1; i += 1) {
    const firstCell = (rows[i]?.querySelector("td")?.textContent ?? "").trim();
    if (OTHER_ROW_RE.test(firstCell)) {
      return `rolled-up row '${firstCell}' sorted above standalone rows`;
    }
  }
  return "";
}

const tableSortOrderIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  for (const table of state.document.querySelectorAll("main table")) {
    const err = checkAscendingNulls(table) || checkOtherRowPinnedLast(table);
    if (err) return err;
  }
  return "";
});

const uiTextHygieneIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  const text = state.document.body?.innerText ?? "";
  if (RAW_DATASET_BANNER_RE.test(text))
    return "raw dataset ID leaked in error banner";
  if (BOGUS_CHAR_SCALE_RE.test(text)) return "bogus 0-1 chars scale rendered";
  if (DUPLICATE_TASKS_RE.test(text))
    return "duplicate task count phrase rendered";
  if (
    text.includes("Unavailable beyond 90 days") &&
    UNAVAIL_ZERO_SCOPE_RE.test(text)
  ) {
    return "Scope: 0 of N rendered alongside Unavailable beyond 90 days";
  }
  return "";
});

function isViewLoading(doc: Document): boolean {
  const text = doc.body?.innerText ?? "";
  return text.includes("Loading the view") || text.includes("Loading session");
}

const secretOrHomePathIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  return checkDomSecretsAndHomePaths(state.document);
});

const brokenRenderedValueIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  return checkBrokenRenderedValues(state.document);
});

const urlTabSyncIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  if (isViewLoading(state.document)) return "";
  return checkUrlTabSync(
    state.window.location.search,
    state.document,
    state.window.location.pathname,
  );
});

const apiViewErrorBannerIssue = extract((state) => {
  if (state.document.readyState !== "complete") return "";
  return checkApiViewErrorBanners(state.document);
});

export const noSidewaysScrollOnDesktop = always(
  () => desktopSidewaysScrollIssue.current === "",
);
export const noSiblingOverlap = always(
  () => siblingOverlapIssue.current === "",
);
export const noCardBorderOverflow = always(
  () => cardOverflowIssue.current === "",
);
export const noVerticalPopoverOrTooltipClip = always(
  () => verticalPopoverOrTooltipIssue.current === "",
);
export const noSvgTextClipOrDuplicateTicks = always(
  () => svgTextIntegrityIssue.current === "",
);
export const activeModeHasNoCalendarCopy = always(
  () => activeModeCopyIssue.current === "",
);
export const tableSortAndRollupInvariants = always(
  () => tableSortOrderIssue.current === "",
);
export const noUiTextHygieneLeaks = always(
  () => uiTextHygieneIssue.current === "",
);
export const noRawSecretsOrHomePathsInDom = always(
  () => secretOrHomePathIssue.current === "",
);
export const noBrokenRenderedValues = always(
  () => brokenRenderedValueIssue.current === "",
);
export const urlTabMatchesActiveTab = always(
  () => urlTabSyncIssue.current === "",
);
export const noApiViewErrorBanners = always(
  () => apiViewErrorBannerIssue.current === "",
);
