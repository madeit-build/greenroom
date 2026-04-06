import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { optionalIntegerEnv, optionalStringEnv, parseIntegerEnv } from "./env.js";
import { runHeartbeatLoop } from "./heartbeat-runner.js";
import type {
  ClaudeCodeApprovalState,
  ClaudeCodeHostMetadata,
  ClaudeCodeSessionTopology,
  ClaudeCodeTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

const HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_SECONDS", 30);
const HEARTBEAT_ONCE = process.env.AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_ONCE === "true";
const HOST_ID = process.env.AGENT_COLLAB_CLAUDE_CODE_HOST_ID ?? `claude-code-${AGENT_NAME}-${process.pid}`;
const DISPLAY_NAME = process.env.AGENT_COLLAB_CLAUDE_CODE_DISPLAY_NAME ?? `${AGENT_NAME} Claude Code`;
const PRIORITY = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PRIORITY", 120);
const CLIENT = process.env.AGENT_COLLAB_CLAUDE_CODE_CLIENT ?? "claude-code";
const TRANSPORT = (process.env.AGENT_COLLAB_CLAUDE_CODE_TRANSPORT ?? "stdio") as ClaudeCodeTransport;
const SESSION_TOPOLOGY = (process.env.AGENT_COLLAB_CLAUDE_CODE_SESSION_TOPOLOGY ?? "sealed-local-cli") as ClaudeCodeSessionTopology;

function buildMetadata(): ClaudeCodeHostMetadata {
  return {
    client: CLIENT,
    transport: TRANSPORT,
    session_topology: SESSION_TOPOLOGY,
    session_id: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_ID"),
    endpoint: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_ENDPOINT"),
    cwd: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CWD") ?? process.cwd(),
    pid: optionalIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PID") ?? process.pid,
    transcript_path: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_TRANSCRIPT_PATH"),
    approval_state: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_APPROVAL_STATE") as ClaudeCodeApprovalState | undefined
  };
}

function defaultCapabilities(): HostCapability[] {
  return ["notify", "claim", "acknowledge"];
}

function parseCapabilities(): HostCapability[] {
  const rawValue = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CAPABILITIES");
  if (!rawValue) {
    return defaultCapabilities();
  }
  return rawValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as HostCapability[];
}

async function sendClaudeCodeHeartbeat(): Promise<HostRegistrationRecord> {
  return apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: HOST_ID,
      host_type: "claude-code",
      display_name: DISPLAY_NAME,
      capabilities: parseCapabilities(),
      metadata: buildMetadata(),
      priority: PRIORITY
    })
  });
}

async function main(): Promise<void> {
  await runHeartbeatLoop({
    heartbeatOnce: HEARTBEAT_ONCE,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    sendHeartbeat: sendClaudeCodeHeartbeat,
    buildHeartbeatPayload: (record) => ({
      agent_name: record.agent_name,
      host_id: record.host_id,
      host_type: record.host_type,
      status: record.status,
      metadata: record.metadata,
      session_id: record.metadata["session_id"] ?? null,
      approval_state: record.metadata["approval_state"] ?? null,
      last_seen_at: record.last_seen_at
    }),
    onError: (error) => {
      console.error("Claude Code heartbeat failed:", error);
    }
  });
}

void main();
