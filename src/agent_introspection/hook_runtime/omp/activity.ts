import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const shimPath =
  process.env["AGENT_INTROSPECTION_SHIM"] ??
  join(
    homedir(),
    ".local/lib/agent-introspection/activity-hooks-v1/activity-shim.sh",
  );

const edgePath =
  process.env["AGENT_INTROSPECTION_EDGE"] ??
  join(homedir(), ".local/lib/agent-introspection/edge.mjs");

interface EdgeDirectApi {
  emitOmpEventDirect?(
    event: string,
    envelope: Record<string, unknown>,
    options?: { edgeScriptPath?: string; triggerFlush?: boolean },
  ): number;
  emitOmpPromptDirect?(
    sessionId: string,
    prompt: string,
    options?: { edgeScriptPath?: string; triggerFlush?: boolean },
  ): boolean;
}

let edgeModulePromise: Promise<EdgeDirectApi | null> | null = null;

function loadDirectEdge(): Promise<EdgeDirectApi | null> {
  if (process.env["AGENT_INTROSPECTION_SHIM"] || !existsSync(edgePath)) {
    return Promise.resolve(null);
  }
  edgeModulePromise ??= import(pathToFileURL(edgePath).href)
    .then((mod: unknown) => (mod as EdgeDirectApi) ?? null)
    .catch(() => null);
  return edgeModulePromise;
}

const hooksLog = join(homedir(), ".local/share/agent-introspection/hooks.log");

type ActivityEvent =
  | "tool_call"
  | "tool_result"
  | "tool_approval_resolved"
  | "auto_retry_start"
  | "auto_retry_end"
  | "session_compact"
  | "input";

interface OmpContext {
  cwd?: unknown;
  isIdle?(): boolean;
  sessionManager?: {
    getSessionId?(): unknown;
  };
}

interface ToolCallEvent {
  toolCallId?: unknown;
  toolName?: unknown;
  input?: unknown;
}

interface ToolResultEvent {
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
  content?: unknown;
  details?: { exitCode?: unknown };
}

interface BeforeAgentStartEvent {
  prompt?: unknown;
}

interface ToolApprovalResolvedEvent {
  toolCallId?: unknown;
  toolName?: unknown;
  approved?: unknown;
}

interface AutoRetryEvent {
  attempt?: unknown;
  success?: unknown;
}

interface SessionCompactEvent {
  trigger?: unknown;
  fromExtension?: unknown;
}

interface InputEvent {
  text?: unknown;
}

type Handler<E> = (event: E, context: OmpContext) => void;

interface OmpExtensionAPI {
  on(event: "tool_call", handler: Handler<ToolCallEvent>): void;
  on(event: "tool_result", handler: Handler<ToolResultEvent>): void;
  on(
    event: "before_agent_start",
    handler: Handler<BeforeAgentStartEvent>,
  ): void;
  on(
    event: "tool_approval_resolved",
    handler: Handler<ToolApprovalResolvedEvent>,
  ): void;
  on(
    event: "auto_retry_start" | "auto_retry_end",
    handler: Handler<AutoRetryEvent>,
  ): void;
  on(event: "session_compact", handler: Handler<SessionCompactEvent>): void;
  on(event: "input", handler: Handler<InputEvent>): void;
}

function sessionId(context: OmpContext): string | undefined {
  const value = context?.sessionManager?.getSessionId?.();
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      typeof part?.text === "string" ? (part.text as string) : "",
    )
    .join("\n");
}

function exitCodeOf(event: ToolResultEvent): number | undefined {
  const code = event.details?.exitCode;
  return typeof code === "number" && Number.isFinite(code) ? code : undefined;
}

type LoggedEvent = ActivityEvent | "before_agent_start";

type FailureStage = "spawn" | "emit" | "otlp";

function failureCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "error";
}

function logFailure(
  event: LoggedEvent,
  stage: FailureStage,
  error: unknown,
): void {
  try {
    mkdirSync(dirname(hooksLog), { recursive: true });
    appendFileSync(
      hooksLog,
      `${new Date().toISOString()} omp ${event} ${stage} ${failureCode(error)}\n`,
    );
    // oxlint-disable-next-line eslint/no-empty -- the hook log is the last place a failure can go, so a failure to write it is dropped
  } catch {}
}

function emit(
  event: ActivityEvent,
  context: OmpContext,
  fields: Record<string, unknown>,
): void {
  try {
    const session = sessionId(context);
    if (session === undefined) return;
    const cwd = typeof context.cwd === "string" ? context.cwd : "";
    const payload = { session_id: session, cwd, ...fields };
    if (!process.env["AGENT_INTROSPECTION_SHIM"] && existsSync(edgePath)) {
      loadDirectEdge()
        .then((edge) => {
          if (edge?.emitOmpEventDirect) {
            edge.emitOmpEventDirect(event, payload, {
              edgeScriptPath: edgePath,
            });
            return;
          }
          emitViaShim(event, payload);
        })
        .catch((error: unknown) => logFailure(event, "emit", error));
      return;
    }
    emitViaShim(event, payload);
  } catch (error) {
    logFailure(event, "emit", error);
  }
}

function emitViaShim(
  event: ActivityEvent,
  payload: Record<string, unknown>,
): void {
  if (!existsSync(shimPath)) return;
  const child = spawn("/bin/sh", [shimPath, "omp", event], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.on("error", (error) => logFailure(event, "spawn", error));
  child.stdin?.on("error", (error) => logFailure(event, "emit", error));
  child.stdin?.end(JSON.stringify(payload));
  child.unref();
}

type OtlpValue = { stringValue: string } | { intValue: string };

function configFilePath(
  env: Record<string, string | undefined>,
  home: string,
): string {
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  const base = xdg ? xdg : join(home, ".config");
  return join(base, "agent-introspection", "config.toml");
}

const ENDPOINT_LINE =
  /^otlp_logs_endpoint\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/;

function parseHooksEndpoint(text: string): string | undefined {
  let inHooks = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      inHooks = header[1]!.trim() === "hooks";
      continue;
    }
    if (!inHooks) continue;
    const match = ENDPOINT_LINE.exec(line);
    const value = match ? (match[1] ?? match[2] ?? "").trim() : "";
    if (value) return value;
  }
  return undefined;
}

function readHooksOtlpEndpoint(path: string): string | undefined {
  try {
    return existsSync(path)
      ? parseHooksEndpoint(readFileSync(path, "utf8"))
      : undefined;
  } catch {
    return undefined;
  }
}

export function otlpLogsUrl(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string | undefined {
  const override = env["AGENT_INTROSPECTION_OTLP_LOGS_ENDPOINT"]?.trim();
  if (override) return override;
  const logs = env["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"]?.trim();
  if (logs) return logs;
  const base = env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim();
  if (base) return `${base.replace(/\/+$/, "")}/v1/logs`;
  return readHooksOtlpEndpoint(configFilePath(env, home));
}

function otlpHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const raw =
    process.env["OTEL_EXPORTER_OTLP_LOGS_HEADERS"] ??
    process.env["OTEL_EXPORTER_OTLP_HEADERS"];
  for (const pair of (raw ?? "").split(",")) {
    const at = pair.indexOf("=");
    if (at > 0)
      headers[decodeURIComponent(pair.slice(0, at).trim())] =
        decodeURIComponent(pair.slice(at + 1).trim());
  }
  return headers;
}

function attribute(
  key: string,
  value: OtlpValue,
): { key: string; value: OtlpValue } {
  return { key, value };
}

function exportPrompt(prompt: unknown, context: OmpContext): void {
  try {
    if (process.env["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] !== "1") {
      return;
    }
    const url = otlpLogsUrl();
    const session = sessionId(context);
    if (
      url === undefined ||
      session === undefined ||
      typeof prompt !== "string" ||
      prompt === ""
    ) {
      return;
    }
    const now = `${BigInt(Date.now()) * 1_000_000n}`;
    const body = {
      resourceLogs: [
        {
          resource: {
            attributes: [
              attribute("service.name", {
                stringValue: process.env["OTEL_SERVICE_NAME"] ?? "oh-my-pi",
              }),
            ],
          },
          scopeLogs: [
            {
              scope: { name: "agent-introspection.activity" },
              logRecords: [
                {
                  timeUnixNano: now,
                  observedTimeUnixNano: now,
                  severityText: "INFO",
                  body: { stringValue: "omp.user_prompt" },
                  attributes: [
                    attribute("event.name", { stringValue: "omp.user_prompt" }),
                    attribute("session.id", { stringValue: session }),
                    attribute("prompt", { stringValue: prompt }),
                    attribute("prompt_length", {
                      intValue: `${prompt.length}`,
                    }),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    fetch(url, {
      method: "POST",
      headers: otlpHeaders(),
      body: JSON.stringify(body),
    }).catch((error: unknown) =>
      logFailure("before_agent_start", "otlp", error),
    );
  } catch (error) {
    logFailure("before_agent_start", "otlp", error);
  }
}

function dispatchPromptExport(prompt: unknown, context: OmpContext): void {
  if (process.env["AGENT_INTROSPECTION_SHIM"] || !existsSync(edgePath)) {
    exportPrompt(prompt, context);
    return;
  }
  const session = sessionId(context);
  if (session === undefined || typeof prompt !== "string" || prompt === "") {
    return;
  }
  loadDirectEdge()
    .then((mod) => {
      if (mod?.emitOmpPromptDirect) {
        mod.emitOmpPromptDirect(session, prompt, { edgeScriptPath: edgePath });
        return;
      }
      exportPrompt(prompt, context);
    })
    .catch(() => {
      exportPrompt(prompt, context);
    });
}

export default function registerOmpActivityHooks(api: OmpExtensionAPI): void {
  api.on("tool_call", (event, context) => {
    emit("tool_call", context, {
      tool_use_id: event.toolCallId,
      tool_name: event.toolName,
      tool_input: event.input,
    });
  });
  api.on("tool_result", (event, context) => {
    if (event.isError !== true) return;
    emit("tool_result", context, {
      tool_use_id: event.toolCallId,
      tool_name: event.toolName,
      error: textOf(event.content),
      exit_code: exitCodeOf(event),
    });
  });
  api.on("before_agent_start", (event, context) => {
    dispatchPromptExport(event.prompt, context);
  });
  api.on("tool_approval_resolved", (event, context) => {
    emit("tool_approval_resolved", context, {
      tool_use_id: event.toolCallId,
      tool_name: event.toolName,
      approved: event.approved,
    });
  });
  api.on("auto_retry_start", (event, context) => {
    emit("auto_retry_start", context, { attempt: event.attempt });
  });
  api.on("auto_retry_end", (event, context) => {
    emit("auto_retry_end", context, {
      attempt: event.attempt,
      success: event.success,
    });
  });
  api.on("session_compact", (event, context) => {
    const trigger =
      typeof event.trigger === "string"
        ? event.trigger
        : event.fromExtension === true
          ? "extension"
          : "auto";
    emit("session_compact", context, { trigger });
  });
  api.on("input", (event, context) => {
    const idle = context?.isIdle?.() ?? true;
    if (!idle) {
      emit("input", context, { text: event.text, idle });
    }
  });
}
