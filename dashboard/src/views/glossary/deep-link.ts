import { useEffect, useRef, useState } from "react";
import type { SignalDefinition } from "../../contracts";
import {
  conceptAnchorId,
  readGlossaryUrlState,
  type GlossaryTab,
  type GlossaryUrlState,
} from "./catalog";

export const SIGNALS_PAGE_SIZE = 20;

export type SignalDeepLink = {
  signal: string;
  nonce: number;
};

export function resolveGlossaryDeepLinkState(
  urlState: GlossaryUrlState,
  initialTab?: GlossaryTab,
): GlossaryUrlState {
  const signal = urlState.signal?.trim() || null;
  const tab: GlossaryTab =
    signal && initialTab === undefined ? "signals" : urlState.tab;
  return { ...urlState, tab, signal };
}

export function readResolvedGlossaryUrlState(
  initialTab?: GlossaryTab,
): GlossaryUrlState {
  return resolveGlossaryDeepLinkState(
    readGlossaryUrlState(initialTab),
    initialTab,
  );
}

export function findSignalPage(
  signals: readonly SignalDefinition[],
  signalId: string | null,
  pageSize: number,
): number | null {
  if (!signalId || pageSize <= 0) return null;
  const idx = signals.findIndex((def) => def.signal === signalId);
  return idx === -1 ? null : Math.floor(idx / pageSize);
}

export function signalRowClassName(
  isOpen: boolean,
  isSelected: boolean,
): string {
  if (isOpen && isSelected) return "gl-row is-expanded is-selected";
  if (isOpen) return "gl-row is-expanded";
  if (isSelected) return "gl-row is-selected";
  return "gl-row";
}

export function findSignalRowElement(
  signalId: string,
  doc: Pick<Document, "getElementById"> | undefined = typeof document ===
  "undefined"
    ? undefined
    : document,
): Element | null {
  const anchor = doc?.getElementById(signalId) ?? null;
  if (!anchor) return null;
  return typeof anchor.closest === "function"
    ? (anchor.closest("tr") ?? anchor)
    : anchor;
}

export function scrollSignalRowIntoView(
  signalId: string,
  doc?: Pick<Document, "getElementById">,
): boolean {
  const el = findSignalRowElement(signalId, doc);
  if (!el || typeof el.scrollIntoView !== "function") return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
}

export function useConceptHashDeepLink(opts: {
  activeTab: GlossaryTab;
  setActiveTab: (tab: GlossaryTab) => void;
  setSearch: (q: string) => void;
  setViewFilter: (view: string) => void;
  renderVersion: number;
}): void {
  const { activeTab, setActiveTab, setSearch, setViewFilter, renderVersion } =
    opts;
  const [hashAnchor, setHashAnchor] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : conceptAnchorId(window.location.hash),
  );
  const scrolledRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const target = conceptAnchorId(window.location.hash);
      scrolledRef.current = null;
      setHashAnchor(target);
      if (target) {
        setActiveTab("concepts");
        setSearch("");
        setViewFilter("");
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [setActiveTab, setSearch, setViewFilter]);

  useEffect(() => {
    if (typeof document === "undefined" || !hashAnchor) return;
    if (activeTab !== "concepts") {
      setActiveTab("concepts");
      return;
    }
    if (scrolledRef.current === hashAnchor) return;
    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(hashAnchor);
      if (!el) return;
      scrolledRef.current = hashAnchor;
      el.scrollIntoView({ behavior: "auto", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, hashAnchor, renderVersion, setActiveTab]);
}

export function useSignalDeepLink(opts: {
  sorted: readonly SignalDefinition[];
  pageRows: readonly SignalDefinition[];
  pageSize: number;
  deepLink: SignalDeepLink | null;
  setPage: (page: number) => void;
  setExpanded: (
    updater: (cur: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
}): void {
  const { sorted, pageRows, pageSize, deepLink, setPage, setExpanded } = opts;
  const appliedRef = useRef<string | null>(null);
  const scrolledRef = useRef<string | null>(null);
  const signalId = deepLink?.signal ?? null;
  const targetKey = deepLink ? `${deepLink.nonce}:${deepLink.signal}` : null;

  useEffect(() => {
    if (!targetKey || !signalId || appliedRef.current === targetKey) return;
    const targetPage = findSignalPage(sorted, signalId, pageSize);
    if (targetPage === null) return;
    appliedRef.current = targetKey;
    setPage(targetPage);
    setExpanded((cur) => {
      if (cur.has(signalId)) return cur;
      const next = new Set(cur);
      next.add(signalId);
      return next;
    });
  }, [targetKey, signalId, sorted, pageSize, setPage, setExpanded]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !targetKey ||
      !signalId ||
      scrolledRef.current === targetKey
    ) {
      return;
    }
    if (!pageRows.some((def) => def.signal === signalId)) return;
    if (typeof window.requestAnimationFrame !== "function") {
      if (scrollSignalRowIntoView(signalId)) scrolledRef.current = targetKey;
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (scrollSignalRowIntoView(signalId)) {
        scrolledRef.current = targetKey;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [targetKey, signalId, pageRows]);
}
