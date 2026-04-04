import { AGENT_NAME, HEARTBEAT_SECONDS, HOST_ID } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import type { AgentDeliveryRecord, DeliveryActionPacket, ThreadDetail } from "./types.js";

export function firstTemplateParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] : value;
}

export function currentHostId(): string {
  return HOST_ID;
}

export async function buildDeliveryActionPacket(
  agentName: string,
  delivery: AgentDeliveryRecord
): Promise<DeliveryActionPacket> {
  if (!delivery.thread_id) {
    return {
      agentName,
      hostId: currentHostId(),
      delivery,
      thread: null,
      message: null
    };
  }

  const thread = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(delivery.thread_id)}`);
  const message = delivery.message_id
    ? thread.messages.find((candidate) => candidate.id === delivery.message_id) ?? null
    : null;

  return {
    agentName,
    hostId: currentHostId(),
    delivery,
    thread,
    message
  };
}

export async function fetchCurrentHostDeliveries(
  agentName = AGENT_NAME,
  status?: "pending" | "claimed" | "acknowledged"
): Promise<AgentDeliveryRecord[]> {
  const params = new URLSearchParams({
    host_id: currentHostId()
  });
  if (status) {
    params.set("status", status);
  }
  return apiFetch<AgentDeliveryRecord[]>(
    `/agents/${encodeURIComponent(agentName)}/deliveries?${params.toString()}`,
    { headers: authHeaders() }
  );
}

export function buildStatusPayload(health: { status: string }) {
  return {
    apiBaseUrl: process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060",
    agentName: AGENT_NAME,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    health
  };
}
