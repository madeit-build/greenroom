import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity, resolveIdentityForSlot } from "./identity.js";
import { deriveSlot, workspacePath } from "./slot.js";
import {
  CAPABILITY_ACKNOWLEDGE,
  CAPABILITY_CLAIM,
  CAPABILITY_INTERRUPT,
  CAPABILITY_NOTIFY,
  CAPABILITY_STEER,
  CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI,
  CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER,
  HOST_TYPE_CODEX_RPC,
  TRANSPORT_IN_PROCESS,
} from "./constants.js";
import { optionalIntegerEnv, optionalStringEnv, parseBooleanEnv, parseIntegerEnv, requiredEnv } from "./env.js";
import { runHeartbeatLoop } from "./heartbeat-runner.js";
import type {
  CodexRpcHostMetadata,
  CodexRpcSessionTopology,
  CodexRpcThreadStatus,
  CodexRpcTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

const HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_HEARTBEAT_SECONDS", 30);
const HEARTBEAT_ONCE = parseBooleanEnv("AGENT_COLLAB_CODEX_RPC_HEARTBEAT_ONCE", false);
// A handle-derived host id/display name is only knowable after
// resolveIdentityForSlot() runs in main(), so these cannot be module-level consts.
function hostId(): string {
  return process.env.AGENT_COLLAB_CODEX_RPC_HOST_ID ?? `codex-rpc-${currentIdentity().handle}-${process.pid}`;
}
function displayName(): string {
  return process.env.AGENT_COLLAB_CODEX_RPC_DISPLAY_NAME ?? `${currentIdentity().displayName} Codex RPC`;
}
const PRIORITY = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_PRIORITY", 150);
const CLIENT = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT ?? "codex-tui";
const TRANSPORT = (process.env.AGENT_COLLAB_CODEX_RPC_TRANSPORT ?? TRANSPORT_IN_PROCESS) as CodexRpcTransport;
const SESSION_TOPOLOGY = (process.env.AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY ?? CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI) as CodexRpcSessionTopology;
const THREAD_ID = requiredEnv("AGENT_COLLAB_CODEX_RPC_THREAD_ID");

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
  if (metadata.session_topology === CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER) {
    return [CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE, CAPABILITY_STEER, CAPABILITY_INTERRUPT];
  }
  return [CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE];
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
  return apiFetch<HostRegistrationRecord>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: hostId(),
      host_type: HOST_TYPE_CODEX_RPC,
      display_name: displayName(),
      capabilities,
      metadata,
      priority: PRIORITY
    })
  });
}

async function main(): Promise<void> {
  await resolveIdentityForSlot(deriveSlot(workspacePath(), "codex"));
  await runHeartbeatLoop({
    heartbeatOnce: HEARTBEAT_ONCE,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    sendHeartbeat: sendCodexRpcHeartbeat,
    buildHeartbeatPayload: (record) => ({
      agent_handle: record.agent_handle,
      host_id: record.host_id,
      host_type: record.host_type,
      status: record.status,
      metadata: record.metadata,
      thread_id: record.metadata["thread_id"],
      last_seen_at: record.last_seen_at
    }),
    onError: (error) => {
      console.error("Codex RPC heartbeat failed:", error);
    }
  });
}

void main();
