import { describe, expect, test } from "bun:test";

import { normalizeServiceTier } from "./theme-builders-ops";
import { buildThemePacket } from "./themes";

describe("TH-09 service_tier normalization (#333)", () => {
  test("maps empty/null service_tier to unreported while preserving explicit tiers", () => {
    expect(normalizeServiceTier("")).toBe("unreported");
    expect(normalizeServiceTier("   ")).toBe("unreported");
    expect(normalizeServiceTier(null)).toBe("unreported");
    expect(normalizeServiceTier(undefined)).toBe("unreported");
    expect(normalizeServiceTier("normal")).toBe("standard");
    expect(normalizeServiceTier("default")).toBe("standard");
    expect(normalizeServiceTier("standard")).toBe("standard");
    expect(normalizeServiceTier("priority")).toBe("priority");
    expect(normalizeServiceTier("flex")).toBe("flex");
    expect(normalizeServiceTier("batch")).toBe("batch");
    expect(normalizeServiceTier("scale")).toBe("scale");
  });

  test("groups unemitted service_tier under unreported in both snapshot and rollup TH-09", () => {
    const snap = buildThemePacket("TH-09", {
      project_bucket: "p",
      tasks: [
        { task_id: "t1", service_tier: "", cost_usd: 1.0 },
        { task_id: "t2", service_tier: "standard", cost_usd: 2.0 },
        { task_id: "t3", service_tier: "priority", cost_usd: 3.0 },
      ],
    });
    expect(snap.deterministic_tables["service_tier_breakdown"]).toEqual([
      {
        service_tier: "priority",
        tasks: 1,
        total_cost_usd: 3,
        cost_share: 0.5,
      },
      {
        service_tier: "standard",
        tasks: 1,
        total_cost_usd: 2,
        cost_share: 0.3333,
      },
      {
        service_tier: "unreported",
        tasks: 1,
        total_cost_usd: 1,
        cost_share: 0.1667,
      },
    ]);

    const roll = buildThemePacket("TH-09", {
      project_bucket: "p",
      rollup_rows: [
        { tasks: 3, service_tier: "", cost_usd: 1.5 },
        { tasks: 2, service_tier: "normal", cost_usd: 1.5 },
      ],
    });
    expect(roll.deterministic_tables["service_tier_breakdown"]).toEqual([
      {
        service_tier: "standard",
        tasks: 2,
        total_cost_usd: 1.5,
        cost_share: 0.5,
      },
      {
        service_tier: "unreported",
        tasks: 3,
        total_cost_usd: 1.5,
        cost_share: 0.5,
      },
    ]);
  });
});
