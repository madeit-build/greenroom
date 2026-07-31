import { DELIVERY_STATUS_ACKNOWLEDGED, DELIVERY_STATUS_CLAIMED, STATE_IDLE } from "./constants.js";
import { runPollingConsumer, withInFlightGuard } from "./consumer-runner.js";
import { parseBooleanEnv, parseIntegerEnv, requiredEnv } from "./env.js";
import {
  acknowledgeDeliveryForHost,
  buildDeliveryActionPacketForHost,
  claimDeliveryForHost,
  releaseDeliveryForHost
} from "./helpers.js";
import { currentIdentity, resolveIdentityForSlot } from "./identity.js";
import { deriveSlot, workspacePath } from "./slot.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_DELIVERY_POLL_SECONDS", 5);
const CONSUME_ONCE = parseBooleanEnv("AGENT_COLLAB_CLAUDE_CODE_CONSUME_ONCE", false);
const AUTO_ACK = parseBooleanEnv("AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK", false);
const HOST_ID = requiredEnv("AGENT_COLLAB_CLAUDE_CODE_HOST_ID");

let stopPolling: (() => void) | null = null;

const consumeOnce = withInFlightGuard(async (): Promise<void> => {
  try {
    const delivery = await claimDeliveryForHost(currentIdentity().handle, HOST_ID);
    if (!delivery) {
      console.log(JSON.stringify({
        ok: true,
        mode: STATE_IDLE,
        host_id: HOST_ID,
        delivery: null
      }));
      return;
    }

    try {
      const packet = await buildDeliveryActionPacketForHost(currentIdentity().handle, HOST_ID, delivery);

      if (!AUTO_ACK) {
        console.log(JSON.stringify({
          ok: true,
          mode: DELIVERY_STATUS_CLAIMED,
          host_id: HOST_ID,
          packet
        }));
        return;
      }

      const acknowledged = await acknowledgeDeliveryForHost(currentIdentity().handle, HOST_ID, delivery.id);
      console.log(JSON.stringify({
        ok: true,
        mode: DELIVERY_STATUS_ACKNOWLEDGED,
        host_id: HOST_ID,
        packet,
        delivery: acknowledged
      }));
    } catch (error) {
      await releaseDeliveryForHost(currentIdentity().handle, HOST_ID, delivery.id);
      throw error;
    }
  } catch (error) {
    console.error("Claude Code delivery consume failed:", error);
  }
});

function startPollLoop(): void {
  stopPolling = runPollingConsumer(consumeOnce, DELIVERY_POLL_SECONDS);
}

function stopPollLoop(): void {
  if (stopPolling) {
    stopPolling();
    stopPolling = null;
  }
}

async function main(): Promise<void> {
  await resolveIdentityForSlot(deriveSlot(workspacePath(), "claude-code"));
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
