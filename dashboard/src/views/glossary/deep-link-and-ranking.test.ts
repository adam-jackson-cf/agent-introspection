import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Filters, Registry, SignalDefinition } from "../../contracts";
import { Glossary } from ".";
import {
  findSignalPage,
  findSignalRowElement,
  readResolvedGlossaryUrlState,
  resolveGlossaryDeepLinkState,
  scrollSignalRowIntoView,
  SIGNALS_PAGE_SIZE,
  signalRowClassName,
} from "./deep-link";
import { readInitialLookupQuery } from "../tools/lookup";
import { buildSignaturesHref, openLookupRoute } from "../tools/ranking";

const origWindow = globalThis.window;
const origDocument = globalThis.document;

function restoreGlobals() {
  Object.defineProperty(globalThis, "window", {
    value: origWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: origDocument,
    configurable: true,
    writable: true,
  });
}

afterEach(restoreGlobals);

function makeSignal(index: number, view = "tools"): SignalDefinition {
  const padded = String(index).padStart(2, "0");
  return {
    signal: `${view}.sig_${padded}`,
    view: view as SignalDefinition["view"],
    view_title: "Tools",
    title: `Signal ${padded}`,
    question: `Question for signal ${padded}?`,
    unit: "%",
    formula: `100 * sig_${padded}`,
    scope: "harness",
  };
}

function makeRegistry(count: number): Registry {
  const signals = Array.from({ length: count }, (_, i) => makeSignal(i));
  return {
    harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
    signals,
    support: signals.map((def) => ({
      signal: def.signal,
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.usage",
      alignment: "aligned",
      note: "Captured directly.",
    })),
    routes: [
      {
        route: "claude.usage",
        harness: "claude-code",
        harness_label: "Claude Code",
        source: "logs",
        match: "event_name = 'api_request'",
        expect: "rows",
        description: "Claude usage log.",
      },
    ],
    strays: [],
    exclusions: [],
    hidden: [],
  };
}

function stubLocation(search: string, hash = "") {
  Object.defineProperty(globalThis, "window", {
    value: {
      location: {
        href: `http://localhost:4173/glossary${search}${hash}`,
        pathname: "/glossary",
        search,
        hash,
      },
      history: { replaceState: () => {}, pushState: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      cancelAnimationFrame: () => {},
    },
    configurable: true,
    writable: true,
  });
}

const sampleFilters: Filters = {
  start: "2026-11-25T00:00:00.000Z",
  end: "2026-12-10T00:00:00.000Z",
  harness: "oh-my-pi",
  range: 14,
  bucket_class: "code_generation",
  window_mode: "calendar",
};

const toolsViewHref = (id: "tools", next?: Filters) =>
  `/${id}?start=${next?.start ?? ""}&harness=${next?.harness ?? ""}&tab=tools#top`;

describe("Glossary ?signal= deep-link helpers", () => {
  test("forces signals tab and trims signal id when ?signal= is present", () => {
    const resolved = resolveGlossaryDeepLinkState({
      tab: "concepts",
      q: "",
      view: "",
      alignment: "",
      signal: "  tools.sig_22  ",
    });
    expect(resolved.tab).toBe("signals");
    expect(resolved.signal).toBe("tools.sig_22");

    const noSignal = resolveGlossaryDeepLinkState({
      tab: "excluded",
      q: "",
      view: "",
      alignment: "",
      signal: "   ",
    });
    expect(noSignal.tab).toBe("excluded");
    expect(noSignal.signal).toBeNull();
  });

  test("computes 0-based page index across SIGNALS_PAGE_SIZE pages", () => {
    const signals = Array.from({ length: 45 }, (_, i) => makeSignal(i));
    expect(findSignalPage(signals, "tools.sig_00", SIGNALS_PAGE_SIZE)).toBe(0);
    expect(findSignalPage(signals, "tools.sig_19", SIGNALS_PAGE_SIZE)).toBe(0);
    expect(findSignalPage(signals, "tools.sig_20", SIGNALS_PAGE_SIZE)).toBe(1);
    expect(findSignalPage(signals, "tools.sig_41", SIGNALS_PAGE_SIZE)).toBe(2);
    expect(findSignalPage(signals, "missing.signal", SIGNALS_PAGE_SIZE)).toBe(
      null,
    );
    expect(findSignalPage(signals, null, SIGNALS_PAGE_SIZE)).toBeNull();
    expect(findSignalPage(signals, "tools.sig_00", 0)).toBeNull();
  });

  test("formats row highlight and expand classes", () => {
    expect(signalRowClassName(false, false)).toBe("gl-row");
    expect(signalRowClassName(true, false)).toBe("gl-row is-expanded");
    expect(signalRowClassName(false, true)).toBe("gl-row is-selected");
    expect(signalRowClassName(true, true)).toBe(
      "gl-row is-expanded is-selected",
    );
  });

  test("scrolls the containing table row smoothly into view when present", () => {
    const calls: ScrollIntoViewOptions[] = [];
    const fakeRow = {
      scrollIntoView: (opts: ScrollIntoViewOptions) => calls.push(opts),
    } as unknown as Element;
    const fakeAnchor = {
      closest: (selector: string) => (selector === "tr" ? fakeRow : null),
    } as unknown as HTMLElement;
    const fakeDoc = {
      getElementById: (id: string) =>
        id === "tools.sig_22" ? fakeAnchor : null,
    };

    expect(findSignalRowElement("tools.sig_22", fakeDoc)).toBe(fakeRow);
    expect(scrollSignalRowIntoView("tools.sig_22", fakeDoc)).toBe(true);
    expect(calls).toEqual([{ behavior: "smooth", block: "center" }]);
    expect(scrollSignalRowIntoView("missing.signal", fakeDoc)).toBe(false);
  });

  test("initial load with ?signal= on page 2 switches to signals tab, jumps page, expands, and highlights row", () => {
    const registry = makeRegistry(25);
    stubLocation("?tab=concepts&signal=tools.sig_22");

    const parsed = readResolvedGlossaryUrlState();
    expect(parsed.tab).toBe("signals");
    expect(parsed.signal).toBe("tools.sig_22");

    const html = renderToStaticMarkup(createElement(Glossary, { registry }));
    expect(html).toContain('id="glossary-tabpanel-signals"');
    expect(html).toContain("Page 2 of 2");
    expect(html).toContain('id="tools.sig_22"');
    expect(html).toContain('class="gl-row is-expanded is-selected"');
    expect(html).toContain("Question for signal 22?");
    expect(html).toContain('data-zone="lineage"');
  });
});

describe("Tools ranking lookup route and ?q= URL helpers", () => {
  test("buildSignaturesHref targets /tools lookup with active filters and never rewrites to /overview", () => {
    const href = buildSignaturesHref(toolsViewHref, sampleFilters, "  bash  ");
    expect(href).toContain("/tools?");
    expect(href).not.toContain("/overview");
    expect(href).toContain("tab=lookup");
    expect(href).toContain("q=bash");
    expect(href).toContain("harness=oh-my-pi");
    expect(href.endsWith("#top")).toBe(true);

    const cleared = buildSignaturesHref(
      () => "/tools?tab=lookup&q=stale",
      sampleFilters,
      "   ",
    );
    expect(cleared).toBe("/tools?tab=lookup");
    expect(readInitialLookupQuery(undefined, "?tab=lookup&q=bash")).toBe(
      "bash",
    );
  });

  test("openLookupRoute navigates via URL, dispatches popstate, and avoids clicking already-selected tab", () => {
    const navigated: [string, Filters][] = [];
    const dispatched: string[] = [];
    const scheduled: (() => void)[] = [];
    let clicks = 0;
    let selected = "true";

    Object.defineProperty(globalThis, "window", {
      value: {
        dispatchEvent: (ev: Event) => {
          dispatched.push(ev.type);
          return true;
        },
        requestAnimationFrame: (cb: () => void) => {
          scheduled.push(cb);
          return scheduled.length;
        },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: {
        getElementById: (id: string) =>
          id === "tools-tab-lookup"
            ? {
                isConnected: true,
                getAttribute: () => selected,
                click: () => {
                  clicks += 1;
                },
              }
            : null,
      },
      configurable: true,
      writable: true,
    });

    openLookupRoute("/tools?tab=lookup&q=edit", sampleFilters, (u, f) => {
      navigated.push([u, f]);
    });
    expect(navigated).toEqual([["/tools?tab=lookup&q=edit", sampleFilters]]);
    expect(dispatched).toEqual(["popstate"]);
    expect(clicks).toBe(0);
    scheduled.shift()?.();
    expect(clicks).toBe(0);

    selected = "false";
    openLookupRoute("/tools?tab=lookup&q=read", sampleFilters, (u, f) => {
      navigated.push([u, f]);
    });
    expect(clicks).toBe(0);
    scheduled.shift()?.();
    expect(clicks).toBe(1);
  });
});
