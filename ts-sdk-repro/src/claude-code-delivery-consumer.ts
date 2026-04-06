import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import type { AgentDeliveryRecord, DeliveryActionPacket, ThreadDetail } from "./types.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_DELIVERY_POLL_SECONDS", 5);
const CONSUME_ONCE = process.env.AGENT_COLLAB_CLAUDE_CODE_CONSUME_ONCE === "true";
const AUTO_ACK = process.env.AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK === "true";
const HOST_ID = requiredEnv("AGENT_COLLAB_CLAUDE_CODE_HOST_ID");

let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;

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

async function claimCurrentDelivery(): Promise<AgentDeliveryRecord | null> {
  try {
    return await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/claim?host_id=${encodeURIComponent(HOST_ID)}`,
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

async function acknowledgeDelivery(deliveryId: string): Promise<AgentDeliveryRecord> {
  return apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(HOST_ID)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function releaseDelivery(deliveryId: string): Promise<AgentDeliveryRecord> {
  return apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(HOST_ID)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function buildActionPacket(delivery: AgentDeliveryRecord): Promise<DeliveryActionPacket> {
  if (!delivery.thread_id) {
    return {
      agentName: AGENT_NAME,
      hostId: HOST_ID,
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
    agentName: AGENT_NAME,
    hostId: HOST_ID,
    delivery,
    thread,
    message
  };
}

async function consumeOnce(): Promise<void> {
  if (pollInFlight) {
    return;
  }
  pollInFlight = true;

  try {
    const delivery = await claimCurrentDelivery();
    if (!delivery) {
      console.log(JSON.stringify({
        ok: true,
        mode: "idle",
        host_id: HOST_ID,
        delivery: null
      }));
      return;
    }

    try {
      const packet = await buildActionPacket(delivery);

      if (!AUTO_ACK) {
        console.log(JSON.stringify({
          ok: true,
          mode: "claimed",
          host_id: HOST_ID,
          packet
        }));
        return;
      }

      const acknowledged = await acknowledgeDelivery(delivery.id);
      console.log(JSON.stringify({
        ok: true,
        mode: "acknowledged",
        host_id: HOST_ID,
        packet,
        delivery: acknowledged
      }));
    } catch (error) {
      await releaseDelivery(delivery.id);
      throw error;
    }
  } catch (error) {
    console.error("Claude Code delivery consume failed:", error);
  } finally {
    pollInFlight = false;
  }
}

function startPollLoop(): void {
  const intervalMs = Math.max(2, DELIVERY_POLL_SECONDS) * 1000;
  void consumeOnce();
  pollTimer = setInterval(() => {
    void consumeOnce();
  }, intervalMs);
  pollTimer.unref?.();
}

function stopPollLoop(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function main(): Promise<void> {
  if (CONSUME_ONCE) {
    await consumeOnce();
    return;
  }

  startPollLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopPollLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopPollLoop();
  console.error(error);
  process.exit(1);
});
