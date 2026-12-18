import type { ConceptTerm } from "./catalog";

export const SAFETY_CONCEPTS: readonly ConceptTerm[] = [
  {
    id: "term-safety-secrets",
    title: "Secret exposures & trigger types",
    theme: "safety",
    shortSummary:
      "Pre-redaction credential pattern tags (zero raw secrets stored)",
    summary:
      "Metadata-only alerts when a prompt or tool payload matches a credential pattern such as a Prefixed API key, Private key (PEM), JWT token, URI password, Bearer/Basic auth header, CLI Basic auth (-u), or inline password.",
    detail:
      "Detectors stamp the matched category before payloads are scrubbed, so raw secret values are never stored or displayed. PEM = Privacy-Enhanced Mail private key block; JWT = JSON Web Token; CLI Basic auth (-u) = credentials passed inline to curl/wget/http.",
  },
  {
    id: "term-safety-fixture-warning",
    title: "Fixture warnings vs. review candidates",
    theme: "safety",
    shortSummary: "Separates test/sandbox hits from non-test secret candidates",
    summary:
      "Separates unverified secret pattern matches outside test paths (Review candidates) from secret-like patterns found inside test files, test runners, eval sandboxes, or synthetic canaries (Fixture warnings).",
    detail:
      "Fixture warnings are tracked with an independent baseline monitor so high-volume unit tests never drown out non-test candidates while still catching sudden test-fixture regressions.",
  },
  {
    id: "term-safety-pii",
    title: "PII / email exposures & OTel attributes",
    theme: "safety",
    shortSummary:
      "Email matches across prompts, tool I/O, and telemetry metadata",
    summary:
      "Email addresses detected prior to sanitization across user prompts, tool arguments/output, or OpenTelemetry span/log attributes (otel_attr); routine local home-directory paths are excluded.",
    detail:
      "Tracked separately from credentials so benign git author emails or account metadata in OTel attributes cannot obscure real API key or private-key exposures.",
  },
  {
    id: "term-safety-refusals",
    title: "Tool refusals, sandbox denials & guardrails",
    theme: "safety",
    shortSummary: "Policy blocks, approval rejections, and sandbox denials",
    summary:
      "Combined guardrail interventions across policy blocks (harness rule refused a call), approval rejections (user, config, hook, or reviewer declined), and sandbox denials (OS/container sandbox blocked execution).",
    detail:
      "Guardrail telemetry depends on harness support: Antigravity CLI does not emit refusal or approval events, whereas Claude Code, Oh-My-Pi, and Codex harnesses report them per Coverage grid.",
  },
];
