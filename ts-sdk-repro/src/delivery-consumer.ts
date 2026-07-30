import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CHANNEL_ENABLED, DELIVERY_AUTO_CONSUME_ENABLED, DELIVERY_POLL_SECONDS } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { buildDeliveryActionPacket, currentHostId } from "./helpers.js";
import { currentIdentity } from "./identity.js";
import type { AgentDeliveryRecord, DeliveryActionPacket } from "./types.js";
import { buildChannelPayload } from "./channel.js";

let deliveryPollTimer: NodeJS.Timeout | null = null;
let deliveryPollInFlight = false;

async function claimCurrentHostAction(agentName: string): Promise<DeliveryActionPacket | null> {
  try {
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/identities/${encodeURIComponent(agentName)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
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
    `/identities/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentHostId())}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function releaseCurrentHostDelivery(deliveryId: string, agentName: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/identities/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(currentHostId())}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

export async function deliverClaimedAction(server: McpServer, packet: DeliveryActionPacket): Promise<void> {
  const { content, meta } = buildChannelPayload(packet);

  // This is the wake. sendLoggingMessage put deliveries somewhere the model
  // never reads, which is why an idle session could not be reached; a channel
  // notification is injected as a <channel> tag and starts a turn.
  await server.server.notification({
    method: "notifications/claude/channel",
    params: { content, meta }
  });
}

async function consumeCurrentHostDeliveries(server: McpServer): Promise<void> {
  if (!DELIVERY_AUTO_CONSUME_ENABLED || !CHANNEL_ENABLED || deliveryPollInFlight) {
    return;
  }

  deliveryPollInFlight = true;
  try {
    const packet = await claimCurrentHostAction(currentIdentity().handle);
    if (!packet) {
      return;
    }

    try {
      await deliverClaimedAction(server, packet);
      await acknowledgeCurrentHostDelivery(packet.delivery.id, currentIdentity().handle);
    } catch (error) {
      await releaseCurrentHostDelivery(packet.delivery.id, currentIdentity().handle);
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

  // The channel notification resolves whether or not the client registered a
  // listener, so a host that cannot wake a session would claim, emit into
  // nothing, and acknowledge the delivery out of existence. Leaving it queued
  // is what lets a host that can wake a session pick it up.
  if (!CHANNEL_ENABLED) {
    console.error(
      "Delivery poll loop not started: AGENT_COLLAB_MCP_CHANNEL_ENABLED is not true, so this host cannot deliver a channel wake and will not claim deliveries."
    );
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
