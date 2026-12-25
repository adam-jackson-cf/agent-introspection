/**
 * Embedded Oh-My-Pi activity extension assets deployed by `relay.mjs install`.
 * Verified for byte-for-byte parity with `packages/host/runtime/omp/*`
 * by `telemetry/relay/install.test.ts`.
 */

export const OMP_PACKAGE_JSON = `{
  "name": "agent-introspection-activity",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "omp": {
    "extensions": [
      "./activity.ts"
    ]
  }
}
`;

export const OMP_ACTIVITY_TS = `import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const relayPath =
  process.env["AGENT_INTROSPECTION_RELAY"] ??
  join(homedir(), ".local/lib/agent-introspection/relay.mjs");

interface RelayDirectApi {
  emitOmpEventDirect?(
    event: string,
    envelope: Record<string, unknown>,
    options?: { relayScriptPath?: string; triggerFlush?: boolean },
  ): number;
  emitOmpPromptDirect?(
    sessionId: string,
    prompt: string,
    options?: {
      relayScriptPath?: string;
      cwd?: string;
      triggerFlush?: boolean;
    },
  ): boolean;
}

let relayModulePromise: Promise<RelayDirectApi | null> | null = null;

function loadDirectRelay(event: LoggedEvent): Promise<RelayDirectApi | null> {
  if (!existsSync(relayPath)) {
    return Promise.resolve(null);
  }
  if (relayModulePromise === null) {
    relayModulePromise = import(pathToFileURL(relayPath).href)
      .then((mod: unknown) => (mod as RelayDirectApi) ?? null)
      .catch((error: unknown) => {
        relayModulePromise = null;
        logFailure(event, error);
        return null;
      });
  }
  return relayModulePromise;
}

const relayLog = join(
  homedir(),
  ".local/state/agent-introspection/relay/omp-extension.log",
);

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
    .join("\\n");
}

function exitCodeOf(event: ToolResultEvent): number | undefined {
  const code = event.details?.exitCode;
  return typeof code === "number" && Number.isFinite(code) ? code : undefined;
}

type LoggedEvent = ActivityEvent | "before_agent_start";

function failureCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "error";
}

function logFailure(event: LoggedEvent, error: unknown): void {
  try {
    mkdirSync(dirname(relayLog), { recursive: true });
    appendFileSync(
      relayLog,
      \`\${new Date().toISOString()} omp \${event} emit \${failureCode(error)}\\n\`,
    );
    // oxlint-disable-next-line eslint/no-empty -- the relay log is the last place a failure can go, so a failure to write it is dropped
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
    loadDirectRelay(event)
      .then((relay) => {
        relay?.emitOmpEventDirect?.(event, payload, {
          relayScriptPath: relayPath,
        });
      })
      .catch((error: unknown) => logFailure(event, error));
  } catch (error) {
    logFailure(event, error);
  }
}

function dispatchPromptExport(prompt: unknown, context: OmpContext): void {
  const session = sessionId(context);
  if (session === undefined || typeof prompt !== "string" || prompt === "") {
    return;
  }
  const cwd = typeof context.cwd === "string" ? context.cwd : "";
  loadDirectRelay("before_agent_start")
    .then((relay) => {
      relay?.emitOmpPromptDirect?.(session, prompt, {
        relayScriptPath: relayPath,
        cwd,
      });
    })
    .catch((error: unknown) => logFailure("before_agent_start", error));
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
`;
