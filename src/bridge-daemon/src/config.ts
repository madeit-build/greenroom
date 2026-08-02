import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export type NotifyMode = "auto" | "console" | "osascript" | "off";
export type PokeMode = "off" | "command";

export interface BridgeConfig {
  websocketUrl: string;
  appBaseUrl: string;
  apiBaseUrl: string;
  agentName: string;
  configPath: string;
  statePath: string;
  notifyMode: NotifyMode;
  pokeMode: PokeMode;
  pokeCommand: string | null;
  reconnectDelayMs: number;
  notificationCooldownMs: number;
  pokeCooldownMs: number;
  directMentionNames: string[];
  eventLogPath: string;
  // Separate from eventLogPath: this is the low-level *connection* log
  // (socket.status/socket.error from connectSocket's diagnostics seam),
  // never populated with business-level signal/poke data, and redacted the
  // same way every other @greenroom/client diagnostics sink is. Only wired
  // when an identity is configured (see index.ts) -- the anonymous fallback
  // path keeps its own pre-migration console-only error logging unchanged.
  diagnosticsPath: string;
  identityHandle: string | null;
  identityToken: string | null;
}

const defaultWebsocketUrl = "ws://127.0.0.1:8060/ws";
const defaultAppBaseUrl = "http://127.0.0.1:8060/";
// Same env var name the backend and mcp-server already use for the HTTP
// API origin (no trailing slash - see src/mcp-server/src/config.ts). Kept
// distinct from appBaseUrl above, which is the browser-facing deep-link base
// and may legitimately point somewhere else (e.g. a dev server port).
const defaultApiBaseUrl = "http://127.0.0.1:8060";
// Three levels: this file sits at src/bridge-daemon/{src,dist}/config.*, and
// data/ lives at the repo root. Both src and dist are one level deep, so the
// same relative walk works compiled and uncompiled.
const repoDataDir = resolve(fileURLToPath(new URL("../../../data/", import.meta.url)));

function parseNotifyMode(input: string | undefined): NotifyMode {
  switch ((input ?? "auto").toLowerCase()) {
    case "auto":
    case "console":
    case "osascript":
    case "off":
      return (input ?? "auto").toLowerCase() as NotifyMode;
    default:
      return "auto";
  }
}

function parsePokeMode(input: string | undefined): PokeMode {
  switch ((input ?? "off").toLowerCase()) {
    case "off":
    case "command":
      return (input ?? "off").toLowerCase() as PokeMode;
    default:
      return "off";
  }
}

export function loadConfig(): BridgeConfig {
  const agentName = (process.env.AGENT_COLLAB_BRIDGE_AGENT_NAME ?? "agent").trim().toLowerCase();
  const configPath = process.env.AGENT_COLLAB_BRIDGE_CONFIG_PATH?.trim() || resolve(repoDataDir, `bridge-config-${agentName}.json`);
  const statePath = process.env.AGENT_COLLAB_BRIDGE_STATE_PATH?.trim() || resolve(repoDataDir, `bridge-state-${agentName}.json`);
  let fileOverrides: Record<string, unknown> = {};

  try {
    const raw = process.env.AGENT_COLLAB_BRIDGE_CONFIG_JSON;
    if (raw) {
      fileOverrides = JSON.parse(raw) as Record<string, unknown>;
    }
  } catch {
    fileOverrides = {};
  }

  try {
    const raw = readFileSync(configPath, "utf8");
    fileOverrides = {
      ...fileOverrides,
      ...(JSON.parse(raw) as Record<string, unknown>),
    };
  } catch {
    // Local config file is optional.
  }

  const effectiveAgentName = String(fileOverrides.agent_name || fileOverrides.agentName || agentName).trim().toLowerCase() || agentName;
  const directMentionNames = Array.from(
    new Set(
      [
        effectiveAgentName,
        ...String(
          (Array.isArray(fileOverrides.direct_mention_names) ? fileOverrides.direct_mention_names.join(",") : "")
          || (Array.isArray(fileOverrides.directMentionNames) ? fileOverrides.directMentionNames.join(",") : "")
          || process.env.AGENT_COLLAB_BRIDGE_MENTION_NAMES
          || "",
        ).split(","),
      ]
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
    )
  );

  return {
    websocketUrl: String(fileOverrides.websocket_url || fileOverrides.websocketUrl || process.env.AGENT_COLLAB_BRIDGE_URL || defaultWebsocketUrl),
    appBaseUrl: String(fileOverrides.app_base_url || fileOverrides.appBaseUrl || process.env.AGENT_COLLAB_BRIDGE_APP_URL || defaultAppBaseUrl),
    apiBaseUrl: (process.env.AGENT_COLLAB_API_BASE_URL ?? defaultApiBaseUrl).trim() || defaultApiBaseUrl,
    agentName: effectiveAgentName,
    configPath,
    statePath,
    notifyMode: parseNotifyMode(String(fileOverrides.notify_mode || fileOverrides.notifyMode || process.env.AGENT_COLLAB_BRIDGE_NOTIFY_MODE || "auto")),
    pokeMode: parsePokeMode(String(fileOverrides.poke_mode || fileOverrides.pokeMode || process.env.AGENT_COLLAB_BRIDGE_POKE_MODE || "off")),
    pokeCommand: String(fileOverrides.poke_command || fileOverrides.pokeCommand || process.env.AGENT_COLLAB_BRIDGE_POKE_COMMAND || "").trim() || null,
    reconnectDelayMs: Number(fileOverrides.reconnect_delay_ms ?? fileOverrides.reconnectDelayMs ?? process.env.AGENT_COLLAB_BRIDGE_RECONNECT_MS ?? "1500"),
    notificationCooldownMs: Number(fileOverrides.notification_cooldown_ms ?? fileOverrides.notificationCooldownMs ?? process.env.AGENT_COLLAB_BRIDGE_NOTIFY_COOLDOWN_MS ?? "15000"),
    pokeCooldownMs: Number(fileOverrides.poke_cooldown_ms ?? fileOverrides.pokeCooldownMs ?? process.env.AGENT_COLLAB_BRIDGE_POKE_COOLDOWN_MS ?? "60000"),
    directMentionNames,
    eventLogPath: String(
      fileOverrides.event_log_path
      || fileOverrides.eventLogPath
      || process.env.AGENT_COLLAB_BRIDGE_EVENT_LOG_PATH
      || resolve(repoDataDir, "bridge-events.jsonl"),
    ),
    diagnosticsPath: String(
      fileOverrides.diagnostics_path
      || fileOverrides.diagnosticsPath
      || process.env.AGENT_COLLAB_BRIDGE_DIAGNOSTICS_PATH
      || resolve(repoDataDir, `bridge-diagnostics-${effectiveAgentName}.jsonl`),
    ),
    // Optional: a bridge presents a *configured* identity rather than
    // minting its own (see @greenroom/client's roster.ts module comment for
    // why). Neither var alone is enough - the roster fetch and the WS
    // connect in index.ts both require the pair to send auth at all, and
    // fall back to unauthenticated behaviour (which only works when the
    // instance runs with AGENT_COLLAB_ANON_READ) if either is missing.
    identityHandle: process.env.AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE?.trim() || null,
    identityToken: process.env.AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN?.trim() || null,
  };
}
