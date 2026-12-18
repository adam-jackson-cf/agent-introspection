/**
 * Deterministic Stage 2 theme builder for TH-08 (Codebase Health & Structural Drift).
 *
 * Parity port of `_build_th08` and helpers from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import { sanitizeText } from "./jev-actions";
import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  caveat,
  compareStrings,
  countCommits,
  faultWindowComplete,
  fmean,
  isNonCodeBucket,
  num,
  parseIsoUtc,
  rate,
  resolveFaultCutoff,
  roundTo,
  splitTelemetryCoverage,
  type BucketData,
  type CaveatRecord,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

function summarizeLangAst(
  language: string,
  rows: readonly RowRecord[],
): MutableRow {
  const created = rows.filter((r) => asStr(r["change_type"], "") === "created");
  const modified = rows.filter(
    (r) => asStr(r["change_type"], "") !== "created",
  );
  const crSloc = created.map((r) =>
    num(Object.hasOwn(r, "sloc_after") ? r["sloc_after"] : r["sloc"]),
  );
  const crCc = created.map((r) =>
    num(
      Object.hasOwn(r, "cognitive_after")
        ? r["cognitive_after"]
        : r["cognitive_complexity"],
    ),
  );
  const modSlocD = modified.map((r) => num(r["sloc_delta"]));
  const modCcD = modified.map((r) => num(r["cognitive_delta"]));
  return {
    language,
    created_count: created.length,
    created_avg_sloc: crSloc.length > 0 ? roundTo(fmean(crSloc), 2) : null,
    created_avg_cognitive: crCc.length > 0 ? roundTo(fmean(crCc), 2) : null,
    modified_count: modified.length,
    modified_avg_sloc_delta:
      modSlocD.length > 0 ? roundTo(fmean(modSlocD), 2) : null,
    modified_avg_cognitive_delta:
      modCcD.length > 0 ? roundTo(fmean(modCcD), 2) : null,
    complexity_increase_rate: rate(
      modCcD.filter((d) => d > 0).length,
      modCcD.length,
    ),
  };
}

function th08TelemetryCaveats(
  bucket: BucketData,
  uncovered: readonly RowRecord[],
): CaveatRecord[] {
  const caveats: CaveatRecord[] = [];
  if (uncovered.length > 0) {
    caveats.push(
      caveat(
        "ae16_outside_telemetry_coverage",
        `Excluded ${countCommits(uncovered)} commit(s) (${uncovered.length} entities) ` +
          "whose follow-up windows predate retained failure telemetry; their fault " +
          "counts are unmeasured.",
        "warning",
      ),
    );
  }
  if (bucket.fault_linkages.length > 0 && !bucket.fault_telemetry_available) {
    caveats.push(
      caveat(
        "ae16_telemetry_unavailable",
        "Failure telemetry was unavailable when fault linkage was extracted; fault " +
          "counts include only Git-derived reverts and fixups, so fault rates are withheld.",
        "warning",
      ),
    );
  }
  return caveats;
}

function summarizeTh08Faults(
  bucket: BucketData,
): [MutableRow, Record<string, unknown>[]] {
  const faults = bucket.fault_linkages;
  const [measured, uncovered] = splitTelemetryCoverage(bucket);
  const cutoffIso = resolveFaultCutoff(bucket);
  const cutoffEpoch = cutoffIso ? parseIsoUtc(cutoffIso) : null;
  const eligible7d = measured.filter((r) =>
    faultWindowComplete(r, cutoffEpoch, 7),
  );
  const excluded7d = measured.filter(
    (r) => !faultWindowComplete(r, cutoffEpoch, 7),
  );
  const eligible30d = measured.filter((r) =>
    faultWindowComplete(r, cutoffEpoch, 30),
  );
  const excluded30d = measured.filter(
    (r) => !faultWindowComplete(r, cutoffEpoch, 30),
  );
  const f7 = eligible7d.filter((r) => asBool(r["fault_7d"])).length;
  const f30 = eligible30d.filter((r) => asBool(r["fault_30d"])).length;
  const ratchets = faults.filter((r) =>
    asBool(r["monotonic_complexity_ratchet"]),
  ).length;
  const excl7dCommits = countCommits(excluded7d);
  const excl30dCommits = countCommits(excluded30d);
  const caveats: Record<string, unknown>[] = [];
  if (faults.length === 0 && !isNonCodeBucket(bucket)) {
    caveats.push(
      caveat(
        "missing_ae16_faults",
        "No AE-16 longitudinal fault linkages supplied.",
      ),
    );
  }
  if (excluded7d.length > 0 || excluded30d.length > 0) {
    caveats.push(
      caveat(
        "ae16_incomplete_windows",
        `Excluded commits with incomplete follow-up windows at observation_cutoff=` +
          `${cutoffIso || "row-level cutoff"}: ${excl7dCommits} commit(s) ` +
          `(${excluded7d.length} entities) excluded from 7d window, ${excl30dCommits} commit(s) ` +
          `(${excluded30d.length} entities) excluded from 30d window.`,
        "warning",
      ),
    );
  }
  caveats.push(...th08TelemetryCaveats(bucket, uncovered));
  const summary: MutableRow = {
    linked_entities: faults.length,
    observation_cutoff: cutoffIso,
    telemetry_uncovered_entities: uncovered.length,
    eligible_7d_entities: eligible7d.length,
    excluded_7d_entities: excluded7d.length,
    excluded_7d_commits: excl7dCommits,
    fault_evidence: bucket.fault_telemetry_available
      ? "telemetry_and_git"
      : "git_only",
    fault_7d_count: f7,
    fault_7d_rate: bucket.fault_telemetry_available
      ? rate(f7, eligible7d.length)
      : null,
    eligible_30d_entities: eligible30d.length,
    excluded_30d_entities: excluded30d.length,
    excluded_30d_commits: excl30dCommits,
    fault_30d_count: f30,
    fault_30d_rate: bucket.fault_telemetry_available
      ? rate(f30, eligible30d.length)
      : null,
    monotonic_complexity_ratchet_count: ratchets,
    monotonic_complexity_ratchet_rate: rate(ratchets, faults.length),
  };
  return [summary, caveats];
}

function collectAstAndComments(prodAst: readonly RowRecord[]): {
  byLang: Map<string, RowRecord[]>;
  comments: Map<string, number>;
} {
  const byLang = new Map<string, RowRecord[]>();
  const comments = new Map<string, number>();
  for (const snap of prodAst) {
    if (!asBool(snap["comment_only"])) {
      const lang = asStr(snap["language"], "") || "unknown";
      const list = byLang.get(lang);
      if (list) list.push(snap);
      else byLang.set(lang, [snap]);
    }
    const sub = snap["comment_subtypes"];
    if (sub !== null && typeof sub === "object" && !Array.isArray(sub)) {
      for (const [k, v] of Object.entries(sub as Record<string, unknown>)) {
        comments.set(k, (comments.get(k) ?? 0) + asInt(v));
      }
    }
  }
  return { byLang, comments };
}

export function buildTh08(bucket: BucketData): ThemeBuilderResult {
  const prodAst = bucket.ast_snapshots.filter(
    (s) => !asBool(s["is_test_file"]),
  );
  const { byLang, comments } = collectAstAndComments(prodAst);
  const [faultSummary, faultCaveats] = summarizeTh08Faults(bucket);
  const caveats: Record<string, unknown>[] = [];
  if (prodAst.length === 0 && !isNonCodeBucket(bucket)) {
    caveats.push(
      caveat("missing_ae15_ast", "No AE-15 production AST snapshots supplied."),
    );
  }
  caveats.push(...faultCaveats);
  const astByLanguage = [...byLang.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([lang, rows]) => summarizeLangAst(lang, rows));
  const tables: MutableRow = {
    ast_by_language: astByLanguage,
    comment_subtypes: {
      doc_or_explanatory: comments.get("doc_or_explanatory") ?? 0,
      todo_fixme_hack: comments.get("todo_fixme_hack") ?? 0,
      suppression_bypass: comments.get("suppression_bypass") ?? 0,
      narration_boilerplate: comments.get("narration_boilerplate") ?? 0,
    },
    fault_linkage_and_ratcheting: faultSummary,
  };
  const flagged = bucket.fault_linkages
    .filter(
      (r) =>
        asBool(r["fault_7d"]) ||
        asBool(r["fault_30d"]) ||
        asBool(r["monotonic_complexity_ratchet"]),
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((r) => ({
      file_path: sanitizeText(asStr(r["file_path"], "")),
      qualified_name: asStr(r["qualified_name"], ""),
      fault_7d: asBool(r["fault_7d"]),
      fault_30d: asBool(r["fault_30d"]),
      monotonic_complexity_ratchet: asBool(r["monotonic_complexity_ratchet"]),
    }));
  return [tables, flagged, caveats];
}
