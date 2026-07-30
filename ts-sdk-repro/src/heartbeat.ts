import {
  AGENT_AVATAR,
  API_BASE_URL,
  CURRENT_BRANCH,
  CURRENT_REPO,
  HEARTBEAT_SECONDS,
  HOST_CAPABILITIES,
  hostDisplayName,
  HOST_HEARTBEAT_ENABLED,
  hostId,
  HOST_PRIORITY,
  HOST_TYPE
} from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity } from "./identity.js";
import { PRESENCE_CLIENT_TYPE_MCP, TRANSPORT_STDIO } from "./constants.js";
import type { HostRegistrationRecord, PresenceRecord } from "./types.js";

let heartbeatTimer: NodeJS.Timeout | null = null;

async function sendHeartbeat(): Promise<void> {
  await apiFetch<PresenceRecord>("/presence/heartbeat", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      client_type: PRESENCE_CLIENT_TYPE_MCP,
      current_repo: CURRENT_REPO,
      current_branch: CURRENT_BRANCH,
      avatar: AGENT_AVATAR
    })
  });
}

async function sendHostHeartbeat(): Promise<void> {
  if (!HOST_HEARTBEAT_ENABLED) {
    return;
  }
  await apiFetch<HostRegistrationRecord>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: hostId(),
      host_type: HOST_TYPE,
      display_name: hostDisplayName(),
      capabilities: HOST_CAPABILITIES,
      metadata: {
        adapter: "ts-sdk-repro",
        transport: TRANSPORT_STDIO,
        pid: process.pid,
        api_base_url: API_BASE_URL,
        current_repo: CURRENT_REPO,
        current_branch: CURRENT_BRANCH
      },
      priority: HOST_PRIORITY
    })
  });
}

async function sendPresenceAndHostHeartbeat(): Promise<void> {
  const results = await Promise.allSettled([sendHeartbeat(), sendHostHeartbeat()]);
  for (const result of results) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }
}

export function startHeartbeatLoop(): void {
  const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
  void sendPresenceAndHostHeartbeat().catch((error) => {
    console.error("Initial heartbeat failed:", error);
  });
  heartbeatTimer = setInterval(() => {
    void sendPresenceAndHostHeartbeat().catch((error) => {
      console.error("Heartbeat failed:", error);
    });
  }, intervalMs);
  heartbeatTimer.unref?.();
}

export function stopHeartbeatLoop(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}
