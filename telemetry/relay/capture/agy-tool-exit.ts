/**
 * Antigravity CLI (`agy`) `run_command` exit code and failure signature helpers.
 *
 * Keeps bounded exit metadata in per-conversation state and resolves exit codes
 * from PostToolUse payloads, state cache, or the tail of `transcript.jsonl`.
 */

import {
  normalizedFailureLine,
  SIGNATURE_CHARS,
  signatureHash,
} from "../../protocol/metadata";
import {
  extractExitErrorSummary,
  lookupParentConversationDetailed,
  lookupStepExitInTranscript,
  readNewPlannerSteps,
  resolvePlannerStepTimings,
  type AgyToolExit,
} from "./agy-transcript";

export {
  lookupParentConversationDetailed,
  readNewPlannerSteps,
  resolvePlannerStepTimings,
};

const MAX_EXIT_CODE_ENTRIES = 200;
const MAX_ERROR_SIG_ENTRIES = 50;
const EXIT_CODE_TEXT_RE = /\bCommand exited with code (-?\d+)\b/;
const PAYLOAD_RESULT_KEYS = ["toolResult", "result", "toolResponse"] as const;
const STRING_OUTPUT_KEYS = ["output", "content", "stdout", "text"] as const;

export interface ResolvedToolExit {
  exitCode: number | null;
  errorSummary: string;
}

export interface EvaluatedToolOutcome {
  exitCode: number | null;
  isError: boolean;
  normErr: string;
  sig: string;
  sigHash: string;
}

function asPlainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function pruneOldestKeys(
  map: Record<string, unknown>,
  maxEntries: number,
): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  for (const oldKey of keys.slice(0, keys.length - maxEntries)) {
    delete map[oldKey];
  }
}

export function recordToolExits(
  state: Record<string, unknown>,
  toolExits: readonly AgyToolExit[],
): void {
  if (toolExits.length === 0) return;
  const exitCodes = asPlainObject(state["step_exit_codes"]);
  const errorSigs = asPlainObject(state["step_error_sigs"]);
  for (const entry of toolExits) {
    const key = String(entry.stepIndex);
    exitCodes[key] = entry.exitCode;
    if (entry.exitCode === 0) {
      delete errorSigs[key];
      continue;
    }
    const sig = normalizedFailureLine(entry.errorSummary).slice(
      0,
      SIGNATURE_CHARS,
    );
    if (sig) errorSigs[key] = sig;
  }
  pruneOldestKeys(exitCodes, MAX_EXIT_CODE_ENTRIES);
  pruneOldestKeys(errorSigs, MAX_ERROR_SIG_ENTRIES);
  state["step_exit_codes"] = exitCodes;
  state["step_error_sigs"] = errorSigs;
}

function directExitCodeFromObj(obj: Record<string, unknown>): number | null {
  if (isInt(obj["exitCode"])) return obj["exitCode"];
  if (isInt(obj["exit_code"])) return obj["exit_code"];
  return null;
}

function firstStringOutput(obj: Record<string, unknown>): string {
  for (const key of STRING_OUTPUT_KEYS) {
    if (typeof obj[key] === "string" && obj[key]) return obj[key];
  }
  return "";
}

function checkDirectPayloadExit(
  payload: Record<string, unknown>,
): ResolvedToolExit | null {
  const containers: Array<Record<string, unknown>> = [payload];
  for (const key of PAYLOAD_RESULT_KEYS) {
    const val = payload[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      containers.push(val as Record<string, unknown>);
    }
  }
  for (const container of containers) {
    const exitCode = directExitCodeFromObj(container);
    if (exitCode !== null) {
      const text = firstStringOutput(container);
      return {
        exitCode,
        errorSummary:
          exitCode !== 0 ? extractExitErrorSummary(text, exitCode) : "",
      };
    }
  }
  return null;
}

function collectPayloadOutputStrings(
  payload: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  for (const key of PAYLOAD_RESULT_KEYS) {
    const val = payload[key];
    if (typeof val === "string" && val) {
      out.push(val);
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      const text = firstStringOutput(val as Record<string, unknown>);
      if (text) out.push(text);
    }
  }
  if (typeof payload["output"] === "string" && payload["output"]) {
    out.push(payload["output"]);
  }
  return out;
}

function checkTextPayloadExit(
  payload: Record<string, unknown>,
): ResolvedToolExit | null {
  for (const text of collectPayloadOutputStrings(payload)) {
    const match = EXIT_CODE_TEXT_RE.exec(text);
    if (!match?.[1]) continue;
    const exitCode = Number.parseInt(match[1], 10);
    if (!Number.isInteger(exitCode)) continue;
    return {
      exitCode,
      errorSummary:
        exitCode !== 0 ? extractExitErrorSummary(text, exitCode) : "",
    };
  }
  return null;
}

function resolveFromState(
  state: Record<string, unknown>,
  stepIdx: number,
): ResolvedToolExit | null {
  if (!Number.isInteger(stepIdx) || stepIdx < 0) return null;
  const key = String(stepIdx);
  const codes = asPlainObject(state["step_exit_codes"]);
  const stored = codes[key];
  if (!isInt(stored)) return null;
  const sigs = asPlainObject(state["step_error_sigs"]);
  const rawSig = sigs[key];
  return {
    exitCode: stored,
    errorSummary: stored !== 0 && typeof rawSig === "string" ? rawSig : "",
  };
}

export function resolveToolExit(params: {
  payload: Record<string, unknown>;
  state: Record<string, unknown>;
  stepIdx: number;
  transcriptPath: string;
}): ResolvedToolExit {
  const direct = checkDirectPayloadExit(params.payload);
  if (direct) return direct;
  const fromText = checkTextPayloadExit(params.payload);
  if (fromText) return fromText;
  const fromState = resolveFromState(params.state, params.stepIdx);
  if (fromState) return fromState;
  const fromTranscript = lookupStepExitInTranscript(
    params.transcriptPath,
    params.stepIdx,
  );
  if (fromTranscript) {
    return {
      exitCode: fromTranscript.exitCode,
      errorSummary:
        fromTranscript.exitCode !== 0 ? fromTranscript.errorSummary : "",
    };
  }
  return { exitCode: null, errorSummary: "" };
}

export function evaluateToolOutcome(params: {
  payload: Record<string, unknown>;
  state: Record<string, unknown>;
  stepIdx: number;
  transcriptPath: string;
  rawError: string;
}): EvaluatedToolOutcome {
  const exitInfo = resolveToolExit(params);
  const trimmedError = params.rawError.trim();
  const nonZeroExit = exitInfo.exitCode !== null && exitInfo.exitCode !== 0;
  const isError = trimmedError.length > 0 || nonZeroExit;
  if (!isError) {
    return {
      exitCode: exitInfo.exitCode,
      isError: false,
      normErr: "",
      sig: "",
      sigHash: "",
    };
  }
  const source = trimmedError
    ? params.rawError
    : exitInfo.errorSummary || `Command exited with code ${exitInfo.exitCode}`;
  const normErr = normalizedFailureLine(source);
  return {
    exitCode: exitInfo.exitCode,
    isError: true,
    normErr,
    sig: normErr.slice(0, SIGNATURE_CHARS),
    sigHash: signatureHash(normErr),
  };
}
