import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { optionalIntegerEnv, optionalStringEnv, parseIntegerEnv } from "./env.js";
import type {
  ClaudeCodeApprovalState,
  ClaudeCodeHostMetadata,
  ClaudeCodeSessionTopology,
  ClaudeCodeTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

export const CLAUDE_CODE_HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_SECONDS", 30);
export const CLAUDE_CODE_HOST_ID = process.env.AGENT_COLLAB_CLAUDE_CODE_HOST_ID ?? `claude-code-${AGENT_NAME}-${process.pid}`;
export const CLAUDE_CODE_DISPLAY_NAME = process.env.AGENT_COLLAB_CLAUDE_CODE_DISPLAY_NAME ?? `${AGENT_NAME} Claude Code`;
export const CLAUDE_CODE_PRIORITY = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PRIORITY", 120);
export const CLAUDE_CODE_CLIENT = process.env.AGENT_COLLAB_CLAUDE_CODE_CLIENT ?? "claude-code";
export const CLAUDE_CODE_TRANSPORT = (process.env.AGENT_COLLAB_CLAUDE_CODE_TRANSPORT ?? "stdio") as ClaudeCodeTransport;
export const CLAUDE_CODE_SESSION_TOPOLOGY =
  (process.env.AGENT_COLLAB_CLAUDE_CODE_SESSION_TOPOLOGY ?? "sealed-local-cli") as ClaudeCodeSessionTopology;

export function buildClaudeCodeMetadata(): ClaudeCodeHostMetadata {
  return {
    client: CLAUDE_CODE_CLIENT,
    transport: CLAUDE_CODE_TRANSPORT,
    session_topology: CLAUDE_CODE_SESSION_TOPOLOGY,
    session_id: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_ID"),
    endpoint: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_ENDPOINT"),
    cwd: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CWD") ?? process.cwd(),
    pid: optionalIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PID") ?? process.pid,
    transcript_path: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_TRANSCRIPT_PATH"),
    approval_state: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_APPROVAL_STATE") as ClaudeCodeApprovalState | undefined
  };
}

function defaultClaudeCodeCapabilities(): HostCapability[] {
  return ["notify", "claim", "acknowledge"];
}

export function parseClaudeCodeCapabilities(): HostCapability[] {
  const rawValue = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CAPABILITIES");
  if (!rawValue) {
    return defaultClaudeCodeCapabilities();
  }
  return rawValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as HostCapability[];
}

export async function sendClaudeCodeHeartbeat(): Promise<HostRegistrationRecord> {
  return apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: CLAUDE_CODE_HOST_ID,
      host_type: "claude-code",
      display_name: CLAUDE_CODE_DISPLAY_NAME,
      capabilities: parseClaudeCodeCapabilities(),
      metadata: buildClaudeCodeMetadata(),
      priority: CLAUDE_CODE_PRIORITY
    })
  });
}

export function buildClaudeCodeHeartbeatPayload(record: HostRegistrationRecord): Record<string, unknown> {
  return {
    agent_name: record.agent_name,
    host_id: record.host_id,
    host_type: record.host_type,
    status: record.status,
    metadata: record.metadata,
    session_id: record.metadata["session_id"] ?? null,
    approval_state: record.metadata["approval_state"] ?? null,
    transcript_path: record.metadata["transcript_path"] ?? null,
    cwd: record.metadata["cwd"] ?? null,
    last_seen_at: record.last_seen_at
  };
}
