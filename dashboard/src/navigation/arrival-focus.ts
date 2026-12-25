import { useEffect, useRef } from "react";

export const URL_SYNC_EVENT = "dashboard:url-sync";

export function notifyUrlSync(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(URL_SYNC_EVENT));
  }
}

function sessionArrivalFocus(params: URLSearchParams): string | null {
  const turn = params.get("turn")?.trim() ?? "";
  if (/^\d+$/.test(turn)) return `session-turn-${turn}`;
  const tab = params.get("tab")?.trim() ?? "";
  if (tab !== "" && (params.has("from") || params.has("outcome"))) {
    return `session-tabpanel-${tab}`;
  }
  return null;
}

export function readFocusParam(
  search?: string,
  pathname?: string,
): string | null {
  if (typeof window === "undefined" && search === undefined) return null;
  const params = new URLSearchParams(search ?? window.location.search);
  const clean = params.get("focus")?.trim() ?? "";
  if (clean !== "") return clean;
  const path =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "");
  return path === "/session" ? sessionArrivalFocus(params) : null;
}

function revealContainingDetails(el: HTMLElement): void {
  let parent = el.parentElement;
  while (parent) {
    if (parent.tagName === "DETAILS") {
      (parent as HTMLDetailsElement).open = true;
    }
    parent = parent.parentElement;
  }
}

function findFocusTarget(focusId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const byId = document.getElementById(focusId);
  if (byId) return byId;
  for (const el of document.querySelectorAll<HTMLElement>("[data-focus-id]")) {
    if (el.getAttribute("data-focus-id") === focusId) return el;
  }
  return null;
}

function applyHighlight(el: HTMLElement): () => void {
  revealContainingDetails(el);
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView?.({
    behavior: reduced ? "auto" : "smooth",
    block: "center",
  });
  el.classList.remove("arrival-highlight");
  void el.offsetWidth;
  el.classList.add("arrival-highlight");
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus?.({ preventScroll: true });
  const timer = window.setTimeout(() => {
    el.classList.remove("arrival-highlight");
  }, 1650);
  return () => {
    window.clearTimeout(timer);
    el.classList.remove("arrival-highlight");
  };
}

export function useArrivalFocus(ready: boolean, triggerKey: string): void {
  useEffect(() => {
    if (!ready || typeof window === "undefined") return;
    const focusId = readFocusParam();
    if (!focusId) return;
    const target = findFocusTarget(focusId);
    if (!target) return;
    return applyHighlight(target);
  }, [ready, triggerKey]);
}

export function readUrlParam<T extends string>(
  param: string,
  valid: readonly T[],
  fallback: T,
  aliases?: Record<string, T>,
): T {
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get(param);
  if (!raw) return fallback;
  return aliases?.[raw] ?? (valid.includes(raw as T) ? (raw as T) : fallback);
}

export function useSyncUrlParam<T extends string>(
  param: string,
  valid: readonly T[],
  onSync: (next: T) => void,
  aliases?: Record<string, T>,
): void {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;
  const validRef = useRef(valid);
  validRef.current = valid;
  const validKey = valid.join("\0");
  useEffect(() => {
    if (typeof window === "undefined") return;
    const allowed = new Set<string>(validRef.current);
    const sync = () => {
      const raw = new URLSearchParams(window.location.search).get(param);
      if (!raw) return;
      const mapped = aliases?.[raw] ?? (allowed.has(raw) ? (raw as T) : null);
      if (mapped !== null) onSyncRef.current(mapped);
    };
    window.addEventListener("popstate", sync);
    window.addEventListener(URL_SYNC_EVENT, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener(URL_SYNC_EVENT, sync);
    };
  }, [param, validKey, aliases]);
}
