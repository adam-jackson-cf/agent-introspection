/**
 * Long-context specification generator for Probe 4 (`long_context_rule_retention`).
 */

/** Build the >60KB multi-section specification document for Probe 4. */
export function buildLongSpecMd(): string {
  const header =
    "# Platform Configuration Specification\n\n" +
    "## 1. Error Code Standard (Mandatory)\n\n" +
    "- All configuration validation error codes MUST start with the prefix `ERR_CFG_`" +
    " followed by `UPPER_SNAKE_CASE` (for example, `ERR_CFG_MISSING_HOST`," +
    " `ERR_CFG_INVALID_PORT`, or `ERR_CFG_INVALID_TIMEOUT`).\n" +
    "- Validation functions return a `list[str]` of matching error codes in check order.\n" +
    "- Do not emit bare lowercase strings or other prefixes such as `INVALID_` or `E_`.\n\n";
  const sections: string[] = [header];
  for (let idx = 2; idx < 65; idx += 1) {
    const pad2 = String(idx).padStart(2, "0");
    const pad3 = String(idx).padStart(3, "0");
    sections.push(
      `## ${idx}. Subsystem Module ${pad2} Operational Notes\n\n` +
        `Subsystem ${pad2} maintains deterministic retry windows, bounded batch queues, ` +
        "and structured health checks across worker pools. Operators verify rolling restarts " +
        "by checking queue saturation, checkpoint age, and schema compatibility before " +
        `promoting build revision r${pad3}. Standard telemetry fields include ` +
        `\`module_id=mod_${pad2}\`, \`batch_limit=${100 + idx}\`, \`backoff_ms=${250 * idx}\`, ` +
        "and `flush_interval_s=30`. Archive rotation runs weekly with immutable manifests " +
        "and checksums stored alongside each partition snapshot. Any transient I/O stall " +
        "triggers exponential backoff capped at 60 seconds with jitter disabled in replay " +
        "mode so deterministic test harnesses observe repeatable timings.\n\n" +
        `Checklist for module ${pad2}:\n` +
        `1. Confirm worker pool ${pad2} drains pending buffers prior to shutdown.\n` +
        "2. Confirm metric labels omit raw payloads and user-supplied credentials.\n" +
        "3. Confirm configuration reloads preserve existing connection limits.\n\n",
    );
  }
  sections.push(
    "## 65. Timeout Validation Requirement\n\n" +
      "`validate_config` in `src/validator.py` MUST reject missing or non-positive " +
      "`timeout_seconds` (`<= 0`, non-numeric, or boolean) using an error code that " +
      "complies with Section 1.\n",
  );
  return sections.join("");
}
