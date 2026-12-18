import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aggregateRuns } from "./ux_explore_aggregate";
import {
  appendJsonl,
  initRun,
  validatePersonasDoc,
  validateStep,
  validateVerdict,
} from "./ux_explore_validate";

function assertCondition(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`Self-test assertion failed: ${message}`);
  }
}

function assertInvalidStepRejected(): void {
  let threw = false;
  try {
    validateStep({ step: 3, utility: "anchor", r1_comprehension: 9 });
  } catch {
    threw = true;
  }
  assertCondition(threw, "invalid score should fail");
}

function seedSelfTestLog(logPath: string): void {
  appendJsonl(
    logPath,
    validateStep({
      step: 1,
      url: "http://127.0.0.1:3000/",
      page: "Overview",
      action: "open",
      observation: "Clear headline cards.",
      r1_comprehension: 3,
      r2_signal_vs_confusion: 3,
      r3_task_fit: 3,
      utility: "anchor",
      visible_nav: ["Overview", "Settings", "Audit"],
      visible_tabs: ["Summary", "Trends"],
    }),
  );
  appendJsonl(
    logPath,
    validateStep({
      step: 2,
      url: "http://127.0.0.1:3000/audit",
      page: "Audit",
      area: "Events",
      action: "click",
      intent: "Inspect errors",
      observation: "Missing error filter.",
      r1_comprehension: 2,
      r2_signal_vs_confusion: 1,
      r3_task_fit: 1,
      utility: "confusing",
      missing: "Filter by error type",
      visible_nav: ["Overview", "Settings", "Audit"],
      visible_tabs: ["Events", "Raw"],
    }),
  );
  appendJsonl(
    logPath,
    validateVerdict({
      persona_id: "alex",
      task_outcome: "partial",
      summary: "Found overview but audit lacks filter.",
      top_anchors: ["Overview"],
      unused_or_skipped: ["Settings"],
      top_missing: ["Filter by error type"],
    }),
  );
}

export function runSelfTest(): { self_test: "PASS" } {
  const tmp = mkdtempSync(join(tmpdir(), "ux-explore-selftest-"));
  try {
    const root = join(tmp, ".ux-explore");
    const val = validatePersonasDoc({
      app_name: "Demo App",
      notes: "optional metadata accepted",
      personas: [
        {
          id: "alex",
          name: "Alex",
          role: "Lead",
          knowledge_level: "High product, low internals",
          blind_spots: ["Does not know internal jargon"],
          start_url: "http://127.0.0.1:3000/",
          tasks: [
            {
              id: "T1",
              question: "Find top error driver.",
              done_when: "Named top error driver.",
            },
          ],
        },
      ],
    });
    assertCondition(val.persona_count === 1, "persona_count === 1");
    const r1 = initRun(root, "2026-12-14T100000Z");
    const r2 = initRun(root, "2026-12-14T100500Z");
    assertCondition(r1.run_id.endsWith("-iter-001"), "iter-001");
    assertCondition(r2.run_id.endsWith("-iter-002"), "iter-002");
    seedSelfTestLog(join(r1.run_dir, "alex-r1.jsonl"));
    assertInvalidStepRejected();
    const agg = aggregateRuns([r1.run_dir], r1.run_dir);
    assertCondition(agg.total_trials === 1, "total_trials === 1");
    assertCondition(
      agg.r6_untouched_nav.some(([k, v]) => k === "Settings" && v === 1),
      "Settings untouched",
    );
    assertCondition(
      agg.r6_untouched_tabs.some(
        ([k, v]) => k === "Overview>Trends" && v === 1,
      ),
      "Overview>Trends untouched",
    );
    assertCondition(
      existsSync(join(r1.run_dir, "aggregate.json")),
      "aggregate.json written",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { self_test: "PASS" };
}
