import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  detectExposureKinds,
  redactCoreSecrets,
  redactHomePaths,
  redactOpaqueTokens,
} from "./redact";

interface CanaryEntry {
  name: string;
  parts: string[];
  forbidden_parts: string[];
  exposure_kind: string | null;
}

interface CanaryCorpus {
  positive_canaries: CanaryEntry[];
  benign_lookalikes: string[];
}

const CORPUS: CanaryCorpus = JSON.parse(
  readFileSync(
    resolve(import.meta.dir, "../../tests/fixtures/sanitization_canaries.json"),
    "utf8",
  ),
) as CanaryCorpus;

describe("telemetry/protocol/redact shared canary corpus", () => {
  test("redacts every positive secret, PII, opaque-token, and home-path canary", () => {
    for (const entry of CORPUS.positive_canaries) {
      const sample = entry.parts.join("");
      const forbidden = entry.forbidden_parts.join("");
      if (entry.exposure_kind !== null) {
        expect(detectExposureKinds(sample)).toContain(entry.exposure_kind);
      }
      const cleaned = redactHomePaths(
        redactOpaqueTokens(redactCoreSecrets(sample, true)),
      );
      expect(cleaned).not.toContain(forbidden);
    }
  });

  test("benign lookalikes trigger zero exposure detections", () => {
    for (const sample of CORPUS.benign_lookalikes) {
      expect(detectExposureKinds(sample)).toEqual([]);
    }
  });
});
