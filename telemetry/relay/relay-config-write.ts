/**
 * `relay.toml` and managed auth-token file writer for `relay.mjs install`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_PROXY_LISTEN,
  type RelayDeliveryMode,
} from "../protocol/config";
import {
  NEW_FILE_MODE,
  writeManagedFile,
  type ManagedFileResult,
} from "../protocol/file-edit";
import { updateTomlSection } from "../protocol/toml-edit";

export interface RelayConfigWriteOptions {
  proxy?: boolean;
  proxyListen?: string;
  proxyUpstream?: string;
  promptExport?: boolean;
  hostId?: string;
  authTokenEnv?: string;
  authTokenFile?: string;
  authTokenCommand?: string[];
  saveAuthToken?: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
  dryRun?: boolean;
}

export function maybeSaveAuthToken(
  options: RelayConfigWriteOptions,
  configPath: string,
  env: NodeJS.ProcessEnv,
): { tokenFile?: string; fileResult?: ManagedFileResult } {
  if (!options.saveAuthToken) return {};
  const raw = env["AGENT_INTROSPECTION_RELAY_AUTH_TOKEN"]?.trim() ?? "";
  if (!raw) {
    throw new Error(
      "--save-auth-token requires AGENT_INTROSPECTION_RELAY_AUTH_TOKEN",
    );
  }
  const target = join(resolve(configPath, ".."), "relay-auth-token");
  const fileResult = writeManagedFile({
    target,
    content: `${raw}\n`,
    mode: NEW_FILE_MODE,
    dryRun: Boolean(options.dryRun),
  });
  return { tokenFile: target, fileResult };
}

function buildRelayTable(
  options: RelayConfigWriteOptions,
  resolved: { endpoint: string; mode: RelayDeliveryMode; tokenFile?: string },
): Record<string, unknown> {
  const table: Record<string, unknown> = {
    endpoint: resolved.endpoint,
    mode: resolved.mode,
    prompt_export: Boolean(options.promptExport),
  };
  const optional: Array<[string, unknown]> = [
    ["host_id", options.hostId],
    ["auth_token_env", options.authTokenEnv],
    ["auth_token_file", resolved.tokenFile ?? options.authTokenFile],
    [
      "auth_token_command",
      options.authTokenCommand?.length ? options.authTokenCommand : undefined,
    ],
  ];
  for (const [k, v] of optional) {
    if (v !== undefined) table[k] = v;
  }
  return table;
}

function buildTlsSection(
  options: RelayConfigWriteOptions,
): Record<string, unknown> {
  const tls: Record<string, unknown> = {};
  if (options.caFile) tls["ca_file"] = options.caFile;
  if (options.certFile) tls["cert_file"] = options.certFile;
  if (options.keyFile) tls["key_file"] = options.keyFile;
  return tls;
}

export function writeRelayToml(
  options: RelayConfigWriteOptions,
  configPath: string,
  resolved: { endpoint: string; mode: RelayDeliveryMode; tokenFile?: string },
): ManagedFileResult {
  const before = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const proxyListen = options.proxyListen ?? DEFAULT_PROXY_LISTEN;
  const proxyUpstream = (options.proxyUpstream || resolved.endpoint).replace(
    /\/+$/,
    "",
  );
  let text = updateTomlSection(
    before,
    "relay",
    buildRelayTable(options, resolved),
  );
  const tls = buildTlsSection(options);
  if (Object.keys(tls).length > 0) {
    text = updateTomlSection(text, "relay.tls", tls);
  }
  text = updateTomlSection(text, "relay.otlp_proxy", {
    enabled: Boolean(options.proxy),
    listen: proxyListen,
    upstream: proxyUpstream,
    producers: ["codex", "claude-code", "oh-my-pi"],
    prompt_export: Boolean(options.promptExport),
    fail_closed: true,
  });
  return writeManagedFile({
    target: configPath,
    content: text,
    mode: NEW_FILE_MODE,
    dryRun: Boolean(options.dryRun),
  });
}
