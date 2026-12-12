import { describe, expect, test } from "bun:test";
import { sortRows } from "../../charts";
import type { Row } from "../../contracts";
import { buildKindColumns } from "./daily";

describe("Safety daily category table sorting (#256)", () => {
  test("sorts Signal / category, Surface, and Top harness by displayed human labels", () => {
    const rows: Row[] = [
      {
        event_family: "sensitive_access",
        kind: "gate_bypass",
        surface: "prompt",
        events: 5,
        sessions: 2,
        recent_14d: 5,
        prior_42d: 10,
        top_harness: "codex_exec",
        top_project: "agent-rails",
      },
      {
        event_family: "secret_exposure",
        kind: "prefixed_key",
        surface: "sandbox",
        events: 12,
        sessions: 4,
        recent_14d: 12,
        prior_42d: 15,
        top_harness: "codex-app-server",
        top_project: "agent-introspection",
      },
      {
        event_family: "sensitive_access",
        kind: "env_file",
        surface: "tool_output",
        events: 8,
        sessions: 3,
        recent_14d: 8,
        prior_42d: 12,
        top_harness: "claude-code",
        top_project: "docs",
      },
    ];
    const cols = buildKindColumns(1000, "calendar");
    expect(
      sortRows(rows, { key: "kind", descending: false }, cols).map(
        (r) => r["kind"],
      ),
    ).toEqual(["env_file", "prefixed_key", "gate_bypass"]);

    expect(
      sortRows(rows, { key: "surface", descending: false }, cols).map(
        (r) => r["surface"],
      ),
    ).toEqual(["sandbox", "tool_output", "prompt"]);

    expect(
      sortRows(rows, { key: "top_harness", descending: false }, cols).map(
        (r) => r["top_harness"],
      ),
    ).toEqual(["claude-code", "codex-app-server", "codex_exec"]);
  });
});
