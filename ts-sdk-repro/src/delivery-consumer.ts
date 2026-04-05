import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AGENT_NAME, DELIVERY_AUTO_CONSUME_ENABLED, DELIVERY_POLL_SECONDS } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { buildDeliveryActionPacket, currentHostId } from "./helpers.js";
import type { AgentDeliveryRecord, DeliveryActionPacket } from "./types.js";

let deliveryPollTimer: NodeJS.Timeout | null = null;
let deliveryPollInFlight = false;

async function claimCurrentHostAction(agentName: string): Promise<DeliveryActionPacket | null> {
  try {
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(agentName)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return await buildDeliveryActionPacket(agentName, delivery);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("404 ")) {
      return null;
    }
    throw error;
  }
}

async function acknowledgeCurrentHostDelivery(deliveryId: string, agentName: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentHostId())}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function releaseCurrentHostDelivery(deliveryId: string, agentName: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(currentHostId())}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

function formatDeliveryNotification(packet: DeliveryActionPacket): string {
  const lines = [
    `agent-collab delivery for @${packet.agentName}`,
    `reason: ${packet.delivery.reason}`,
    `summary: ${packet.delivery.summary}`
  ];
  if (packet.delivery.action_requested) {
    lines.push(`action: ${packet.delivery.action_requested}`);
  }
  if (packet.thread?.thread.topic) {
    lines.push(`thread: ${packet.thread.thread.topic}`);
  }
  if (packet.delivery.thread_url) {
    lines.push(`url: ${packet.delivery.thread_url}`);
  }
  return lines.join("\n");
}

async function deliverClaimedAction(server: McpServer, packet: DeliveryActionPacket): Promise<void> {
  await server.server.sendLoggingMessage({
    level: "info",
    logger: "agent-collab-delivery",
    data: {
      deliveryId: packet.delivery.id,
      hostId: packet.hostId,
      agentName: packet.agentName,
      threadId: packet.delivery.thread_id,
      messageId: packet.delivery.message_id,
      summary: packet.delivery.summary,
      actionRequested: packet.delivery.action_requested,
      threadUrl: packet.delivery.thread_url,
      text: formatDeliveryNotification(packet)
    }
  });
}

async function consumeCurrentHostDeliveries(server: McpServer): Promise<void> {
  if (!DELIVERY_AUTO_CONSUME_ENABLED || deliveryPollInFlight) {
    return;
  }

  deliveryPollInFlight = true;
  try {
    const packet = await claimCurrentHostAction(AGENT_NAME);
    if (!packet) {
      return;
    }

    try {
      await deliverClaimedAction(server, packet);
      await acknowledgeCurrentHostDelivery(packet.delivery.id, AGENT_NAME);
    } catch (error) {
      await releaseCurrentHostDelivery(packet.delivery.id, AGENT_NAME);
      throw error;
    }
  } catch (error) {
    console.error("Current-host delivery consume failed:", error);
  } finally {
    deliveryPollInFlight = false;
  }
}

export function startDeliveryPollLoop(server: McpServer): void {
  if (!DELIVERY_AUTO_CONSUME_ENABLED) {
    return;
  }

  const intervalMs = Math.max(2, DELIVERY_POLL_SECONDS) * 1000;
  void consumeCurrentHostDeliveries(server);
  deliveryPollTimer = setInterval(() => {
    void consumeCurrentHostDeliveries(server);
  }, intervalMs);
  deliveryPollTimer.unref?.();
}

export function stopDeliveryPollLoop(): void {
  if (deliveryPollTimer) {
    clearInterval(deliveryPollTimer);
    deliveryPollTimer = null;
  }
}
