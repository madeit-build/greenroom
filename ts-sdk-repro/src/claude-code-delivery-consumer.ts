import { AGENT_NAME } from "./config.js";
import { parseIntegerEnv, requiredEnv } from "./env.js";
import {
  acknowledgeDeliveryForHost,
  buildDeliveryActionPacketForHost,
  claimDeliveryForHost,
  releaseDeliveryForHost
} from "./helpers.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_DELIVERY_POLL_SECONDS", 5);
const CONSUME_ONCE = process.env.AGENT_COLLAB_CLAUDE_CODE_CONSUME_ONCE === "true";
const AUTO_ACK = process.env.AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK === "true";
const HOST_ID = requiredEnv("AGENT_COLLAB_CLAUDE_CODE_HOST_ID");

let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;

async function consumeOnce(): Promise<void> {
  if (pollInFlight) {
    return;
  }
  pollInFlight = true;

  try {
    const delivery = await claimDeliveryForHost(AGENT_NAME, HOST_ID);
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
      const packet = await buildDeliveryActionPacketForHost(AGENT_NAME, HOST_ID, delivery);

      if (!AUTO_ACK) {
        console.log(JSON.stringify({
          ok: true,
          mode: "claimed",
          host_id: HOST_ID,
          packet
        }));
        return;
      }

      const acknowledged = await acknowledgeDeliveryForHost(AGENT_NAME, HOST_ID, delivery.id);
      console.log(JSON.stringify({
        ok: true,
        mode: "acknowledged",
        host_id: HOST_ID,
        packet,
        delivery: acknowledged
      }));
    } catch (error) {
      await releaseDeliveryForHost(AGENT_NAME, HOST_ID, delivery.id);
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
