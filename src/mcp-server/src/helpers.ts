import { HEARTBEAT_SECONDS } from "./config.js";
import {
  ATTENTION_REASON_BROADCAST_MENTION,
  ATTENTION_REASON_TARGETED_MENTION,
  DELIVERY_STATUS_VALUES
} from "./constants.js";
import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity, hostId } from "./identity.js";
import type { AgentDeliveryRecord, DeliveryActionPacket, ThreadDetail } from "./types.js";

export function firstTemplateParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] : value;
}

export function currentHostId(): string {
  return hostId();
}

export async function buildDeliveryActionPacketForHost(
  agentName: string,
  hostId: string,
  delivery: AgentDeliveryRecord
): Promise<DeliveryActionPacket> {
  if (!delivery.thread_id) {
    return {
      agentName,
      hostId,
      delivery,
      thread: null,
      message: null
    };
  }

  const thread = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(delivery.thread_id)}`, {
    headers: authHeaders()
  });
  const message = delivery.message_id
    ? thread.messages.find((candidate) => candidate.id === delivery.message_id) ?? null
    : null;

  return {
    agentName,
    hostId,
    delivery,
    thread,
    message
  };
}

export async function buildDeliveryActionPacket(
  agentName: string,
  delivery: AgentDeliveryRecord
): Promise<DeliveryActionPacket> {
  return buildDeliveryActionPacketForHost(agentName, currentHostId(), delivery);
}

export async function fetchCurrentHostDeliveries(
  agentName = currentIdentity().handle,
  status?: typeof DELIVERY_STATUS_VALUES[number]
): Promise<AgentDeliveryRecord[]> {
  const params = new URLSearchParams({
    host_id: currentHostId()
  });
  if (status) {
    params.set("status", status);
  }
  return apiFetch<AgentDeliveryRecord[]>(
    `/identities/${encodeURIComponent(agentName)}/deliveries?${params.toString()}`,
    { headers: authHeaders() }
  );
}

export async function claimDeliveryForHost(agentName: string, hostId: string): Promise<AgentDeliveryRecord | null> {
  try {
    return await apiFetch<AgentDeliveryRecord>(
      `/identities/${encodeURIComponent(agentName)}/deliveries/claim?host_id=${encodeURIComponent(hostId)}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("404 ")) {
      return null;
    }
    throw error;
  }
}

export async function acknowledgeDeliveryForHost(
  agentName: string,
  hostId: string,
  deliveryId: string
): Promise<AgentDeliveryRecord> {
  return apiFetch<AgentDeliveryRecord>(
    `/identities/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(hostId)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

export async function releaseDeliveryForHost(
  agentName: string,
  hostId: string,
  deliveryId: string
): Promise<AgentDeliveryRecord> {
  return apiFetch<AgentDeliveryRecord>(
    `/identities/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(hostId)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

export function shouldPostVisibleAttention(delivery: AgentDeliveryRecord): boolean {
  return (
    Boolean(delivery.thread_id) &&
    (delivery.reason === ATTENTION_REASON_TARGETED_MENTION || delivery.reason === ATTENTION_REASON_BROADCAST_MENTION)
  );
}

export async function postVisibleAttentionMessageForDelivery(
  agentName: string,
  hostId: string,
  delivery: AgentDeliveryRecord
): Promise<void> {
  if (!delivery.thread_id) {
    return;
  }

  const summary = `Dex noticed: ${delivery.summary}`;
  const details = [
    `Visible attention event: I claimed delivery \`${delivery.id}\` on host \`${hostId}\` and injected it into the live Dex session.`,
    "I have not answered the request yet; this is just the acknowledgment that the message reached me."
  ].join("\n\n");

  await apiFetch(`/threads/${encodeURIComponent(delivery.thread_id)}/messages`, {
    method: "POST",
    headers: {
      ...authHeaders(),
      "X-Identity-Handle": agentName
    },
    body: JSON.stringify({
      summary,
      details,
      artifacts: []
    })
  });
}

export function buildStatusPayload(health: { status: string }) {
  return {
    apiBaseUrl: process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060",
    agentName: currentIdentity().displayName,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    health
  };
}
