import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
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

let heartbeatTimer: NodeJS.Timeout | null = null;

function parseIntegerEnv(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (!rawValue) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`${name} must be an integer`);
  }
  return parsed;
}

function optionalStringEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function optionalIntegerEnv(name: string): number | undefined {
  const rawValue = process.env[name]?.trim();
  if (!rawValue) {
    return undefined;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`${name} must be an integer`);
  }
  return parsed;
}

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

function startHeartbeatLoop(): void {
  const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
  heartbeatTimer = setInterval(() => {
    void sendClaudeCodeHeartbeat()
      .then((record) => {
        console.log(JSON.stringify({
          ok: true,
          mode: "heartbeat",
          host_id: record.host_id,
          session_id: record.metadata["session_id"] ?? null,
          approval_state: record.metadata["approval_state"] ?? null,
          status: record.status,
          last_seen_at: record.last_seen_at
        }));
      })
      .catch((error) => {
        console.error("Claude Code heartbeat failed:", error);
      });
  }, intervalMs);
  heartbeatTimer.unref?.();
}

function stopHeartbeatLoop(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

async function main(): Promise<void> {
  const record = await sendClaudeCodeHeartbeat();
  console.log(JSON.stringify({
    ok: true,
    mode: HEARTBEAT_ONCE ? "once" : "startup",
    agent_name: record.agent_name,
    host_id: record.host_id,
    host_type: record.host_type,
    status: record.status,
    metadata: record.metadata
  }));

  if (HEARTBEAT_ONCE) {
    return;
  }

  startHeartbeatLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopHeartbeatLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopHeartbeatLoop();
  console.error(error);
  process.exit(1);
});
