import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { readFocusParam } from "../navigation/arrival-focus";
import { resolveRadarProjectSelection } from "./radar-picker";
import { resolveActiveQuadrantDomains } from "./useQuadrantZoom";

const RUNS = 100;

const trickyFocusTokenArb = fc
  .string({ minLength: 1, maxLength: 48 })
  .filter((s) => s.trim().length > 0);

const projectIdArb = fc.string({
  unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-_./"),
  minLength: 1,
  maxLength: 20,
});

const uniqueItemsArb = fc
  .uniqueArray(projectIdArb, { minLength: 0, maxLength: 12 })
  .map((ids) => ids.map((id, i) => ({ id, score: i })));

const domainArb = fc
  .tuple(
    fc.double({
      min: -1_000,
      max: 1_000,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    fc.double({ min: 1, max: 1_000, noNaN: true, noDefaultInfinity: true }),
  )
  .map(([min, span]) => ({ min, max: min + span }));

function assertRadarSelection(
  items: readonly { id: string; score: number }[],
  localSelectedId: string,
  globalFilter: string | undefined,
): void {
  const res = resolveRadarProjectSelection({
    items,
    getId: (x) => x.id,
    selectedId: localSelectedId,
    globalProjectFilter: globalFilter,
  });
  const itemIds = new Set(items.map((x) => x.id));
  const expectedAll = localSelectedId === "" && !globalFilter;
  expect(res.isAllMode).toBe(expectedAll);
  if (expectedAll) {
    expect(res.selected).toBeUndefined();
    expect(res.selectedId).toBe("");
    expect(res.subjectLabel).toBe("All projects");
    return;
  }
  if (items.length === 0) {
    expect(res.selected).toBeUndefined();
    expect(res.selectedId).toBe("");
    expect(res.subjectLabel).toBe(globalFilter ?? "Active scope");
    return;
  }
  expect(res.selected).toBeDefined();
  expect(itemIds.has(res.selected!.id)).toBe(true);
  expect(res.selectedId).toBe(res.selected!.id);
  expect(res.anchor).toBe(res.selected);
  expect(res.subjectLabel).toBe(res.selected!.id);
  if (localSelectedId !== "" && itemIds.has(localSelectedId)) {
    expect(res.selectedId).toBe(localSelectedId);
  } else if (globalFilter && itemIds.has(globalFilter)) {
    expect(res.selectedId).toBe(globalFilter);
  }
}

describe("interaction & visualization algebraic properties", () => {
  test("readFocusParam round-trips arbitrary Unicode and CSS-metacharacter tokens (trimmed) without throwing", () => {
    fc.assert(
      fc.property(
        trickyFocusTokenArb,
        fc.constantFrom("/overview", "/safety", "/verification", "/session"),
        (token, path) => {
          const search = `?focus=${encodeURIComponent(token)}`;
          expect(readFocusParam(search, path)).toBe(token.trim());
        },
      ),
      { seed: 20261225, numRuns: RUNS },
    );

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000 }), (turn) => {
        expect(readFocusParam(`?turn=${turn}`, "/session")).toBe(
          `session-turn-${turn}`,
        );
      }),
      { seed: 20261225, numRuns: RUNS },
    );
  });

  test("resolveRadarProjectSelection preserves selection containment, global-filter precedence, and never returns stale IDs", () => {
    fc.assert(
      fc.property(
        uniqueItemsArb,
        fc.oneof(fc.constant(""), projectIdArb),
        fc.option(projectIdArb, { nil: undefined }),
        assertRadarSelection,
      ),
      { seed: 20261225, numRuns: RUNS },
    );
  });

  test("resolveActiveQuadrantDomains honors custom boxes and strictly shrinks/bounds domain as zoom steps increase", () => {
    fc.assert(
      fc.property(
        domainArb,
        domainArb,
        fc.integer({ min: 1, max: 3 }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        (fullX, fullY, zoomStep, axFrac, ayFrac) => {
          const ax = fullX.min + (fullX.max - fullX.min) * axFrac;
          const ay = fullY.min + (fullY.max - fullY.min) * ayFrac;
          const points = [{ id: "p1", label: "P1", x: ax, y: ay, tasks: 10 }];
          const xMed = (fullX.min + fullX.max) / 2;
          const yMed = (fullY.min + fullY.max) / 2;

          const customBox = {
            x: { min: fullX.min, max: xMed },
            y: { min: fullY.min, max: yMed },
          };
          expect(
            resolveActiveQuadrantDomains({
              points,
              selectedId: "p1",
              fullX,
              fullY,
              xMed,
              yMed,
              zoomStep,
              customBox,
            }),
          ).toEqual(customBox);

          const zoomed = resolveActiveQuadrantDomains({
            points,
            selectedId: "p1",
            fullX,
            fullY,
            xMed,
            yMed,
            zoomStep,
            customBox: null,
          });
          expect(zoomed.x.max - zoomed.x.min).toBeLessThan(
            fullX.max - fullX.min,
          );
          expect(zoomed.y.max - zoomed.y.min).toBeLessThan(
            fullY.max - fullY.min,
          );
          expect(zoomed.x.min).toBeGreaterThanOrEqual(fullX.min - 1e-9);
          expect(zoomed.x.max).toBeLessThanOrEqual(fullX.max + 1e-9);
          expect(zoomed.y.min).toBeGreaterThanOrEqual(fullY.min - 1e-9);
          expect(zoomed.y.max).toBeLessThanOrEqual(fullY.max + 1e-9);
        },
      ),
      { seed: 20261225, numRuns: RUNS },
    );
  });
});
