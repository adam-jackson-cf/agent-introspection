/**
 * Command shape classification and ClickHouse SQL template parts for `packages/core`.
 *
 * Re-exports runtime classifiers from `telemetry/protocol/command-shape.ts` and
 * adds verification-substantiveness helpers plus `fill()` / `sqlParts()` matching
 * `src/agent_introspection/foundation/command_shape.py`.
 */

import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
  type CommandShape,
} from "../../telemetry/protocol/command-shape";

export {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
  type CommandShape,
};
export { sqlParts } from "./command-shape-sql";

export type ExposureTier = "compromise" | "test_fixture_warning";

export const SUBSTANTIVE_VERIFICATION_KINDS: ReadonlySet<string> = new Set([
  "unit_test",
  "integration_test",
  "e2e_test",
  "integration_e2e",
  "smoke",
  "full_gate_suite",
  "typecheck",
  "build",
]);

export const NON_SUBSTANTIVE_VERIFICATION_KINDS: ReadonlySet<string> = new Set([
  "lint_format",
  "ci_remote",
]);

export function isSubstantiveVerification(shape: CommandShape): boolean {
  return (
    Boolean(shape.gate_run) ||
    shape.verification_kinds.some((kind) =>
      SUBSTANTIVE_VERIFICATION_KINDS.has(kind),
    )
  );
}

/** Replace `{name}` placeholders literally (without `$`-pattern interpretation). */
export function fill(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  let out = template;
  for (const [name, value] of Object.entries(values)) {
    out = out.replaceAll(`{${name}}`, () => value);
  }
  return out;
}
