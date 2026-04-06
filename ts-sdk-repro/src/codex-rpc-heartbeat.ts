import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import type {
  CodexRpcHostMetadata,
  CodexRpcSessionTopology,
  CodexRpcThreadStatus,
  CodexRpcTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

const HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_HEARTBEAT_SECONDS", 30);
const HEARTBEAT_ONCE = process.env.AGENT_COLLAB_CODEX_RPC_HEARTBEAT_ONCE === "true";
const HOST_ID = process.env.AGENT_COLLAB_CODEX_RPC_HOST_ID ?? `codex-rpc-${AGENT_NAME}-${process.pid}`;
const DISPLAY_NAME = process.env.AGENT_COLLAB_CODEX_RPC_DISPLAY_NAME ?? `${AGENT_NAME} Codex RPC`;
const PRIORITY = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_PRIORITY", 150);
const CLIENT = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT ?? "codex-tui";
const TRANSPORT = (process.env.AGENT_COLLAB_CODEX_RPC_TRANSPORT ?? "in_process") as CodexRpcTransport;
const SESSION_TOPOLOGY = (process.env.AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY ?? "sealed-local-tui") as CodexRpcSessionTopology;
const THREAD_ID = requiredEnv("AGENT_COLLAB_CODEX_RPC_THREAD_ID");

let heartbeatTimer: NodeJS.Timeout | null = null;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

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

function buildMetadata(): CodexRpcHostMetadata {
  return {
    client: CLIENT,
    transport: TRANSPORT,
    session_topology: SESSION_TOPOLOGY,
    thread_id: THREAD_ID,
    endpoint: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_ENDPOINT"),
    thread_status: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_THREAD_STATUS") as CodexRpcThreadStatus | undefined,
    thread_active_flags: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_THREAD_ACTIVE_FLAGS")
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean) ?? [],
    active_turn_id: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_ACTIVE_TURN_ID"),
    rollout_path: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_ROLLOUT_PATH"),
    pid: optionalIntegerEnv("AGENT_COLLAB_CODEX_RPC_PID") ?? process.pid,
    tty: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_TTY"),
    cwd: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_CWD") ?? process.cwd(),
    model: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_MODEL"),
    reasoning_effort: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_REASONING_EFFORT")
  };
}

function defaultCapabilities(metadata: CodexRpcHostMetadata): HostCapability[] {
  if (metadata.session_topology === "shared-app-server") {
    return ["notify", "claim", "acknowledge", "steer", "interrupt"];
  }
  return ["notify", "claim", "acknowledge"];
}

function parseCapabilities(metadata: CodexRpcHostMetadata): HostCapability[] {
  const rawValue = optionalStringEnv("AGENT_COLLAB_CODEX_RPC_CAPABILITIES");
  if (!rawValue) {
    return defaultCapabilities(metadata);
  }
  return rawValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as HostCapability[];
}

async function sendCodexRpcHeartbeat(): Promise<HostRegistrationRecord> {
  const metadata = buildMetadata();
  const capabilities = parseCapabilities(metadata);
  return apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: HOST_ID,
      host_type: "codex-rpc",
      display_name: DISPLAY_NAME,
      capabilities,
      metadata,
      priority: PRIORITY
    })
  });
}

function startHeartbeatLoop(): void {
  const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
  heartbeatTimer = setInterval(() => {
    void sendCodexRpcHeartbeat()
      .then((record) => {
        console.log(JSON.stringify({
          ok: true,
          mode: "heartbeat",
          host_id: record.host_id,
          thread_id: record.metadata["thread_id"],
          status: record.status,
          last_seen_at: record.last_seen_at
        }));
      })
      .catch((error) => {
        console.error("Codex RPC heartbeat failed:", error);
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
  const record = await sendCodexRpcHeartbeat();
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
