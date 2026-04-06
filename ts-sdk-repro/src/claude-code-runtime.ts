import { AGENT_NAME } from "./config.js";
import {
  buildClaudeCodeHeartbeatPayload,
  CLAUDE_CODE_HEARTBEAT_SECONDS,
  CLAUDE_CODE_HOST_ID,
  sendClaudeCodeHeartbeat
} from "./claude-code.js";
import { runPollingConsumer, withInFlightGuard } from "./consumer-runner.js";
import { parseIntegerEnv } from "./env.js";
import {
  acknowledgeDeliveryForHost,
  buildDeliveryActionPacketForHost,
  claimDeliveryForHost,
  releaseDeliveryForHost
} from "./helpers.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_DELIVERY_POLL_SECONDS", 5);
const AUTO_ACK = process.env.AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK === "true";
const RUNTIME_ONCE = process.env.AGENT_COLLAB_CLAUDE_CODE_RUNTIME_ONCE === "true";

class ClaudeCodeRuntime {
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stopPolling: (() => void) | null = null;

  private readonly consumeOnce = withInFlightGuard(async (): Promise<void> => {
    try {
      const delivery = await claimDeliveryForHost(AGENT_NAME, CLAUDE_CODE_HOST_ID);
      if (!delivery) {
        return;
      }

      try {
        const packet = await buildDeliveryActionPacketForHost(AGENT_NAME, CLAUDE_CODE_HOST_ID, delivery);
        if (!AUTO_ACK) {
          console.log(JSON.stringify({
            ok: true,
            mode: "claimed",
            host_id: CLAUDE_CODE_HOST_ID,
            packet
          }));
          return;
        }

        const acknowledged = await acknowledgeDeliveryForHost(AGENT_NAME, CLAUDE_CODE_HOST_ID, delivery.id);
        console.log(JSON.stringify({
          ok: true,
          mode: "acknowledged",
          host_id: CLAUDE_CODE_HOST_ID,
          packet,
          delivery: acknowledged
        }));
      } catch (error) {
        await releaseDeliveryForHost(AGENT_NAME, CLAUDE_CODE_HOST_ID, delivery.id);
        throw error;
      }
    } catch (error) {
      console.error("Claude Code runtime delivery consume failed:", error);
    }
  });

  async start(): Promise<void> {
    const record = await sendClaudeCodeHeartbeat();
    console.log(JSON.stringify({
      ok: true,
      mode: RUNTIME_ONCE ? "once" : "startup",
      ...buildClaudeCodeHeartbeatPayload(record)
    }));

    if (RUNTIME_ONCE) {
      await this.consumeOnce();
      return;
    }

    this.startHeartbeatLoop();
    this.startPollLoop();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.stopPolling) {
      this.stopPolling();
      this.stopPolling = null;
    }
  }

  private startHeartbeatLoop(): void {
    const intervalMs = Math.max(5, CLAUDE_CODE_HEARTBEAT_SECONDS) * 1000;
    this.heartbeatTimer = setInterval(() => {
      void sendClaudeCodeHeartbeat()
        .then((record) => {
          console.log(JSON.stringify({
            ok: true,
            mode: "heartbeat",
            ...buildClaudeCodeHeartbeatPayload(record)
          }));
        })
        .catch((error) => {
          console.error("Claude Code runtime heartbeat failed:", error);
        });
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private startPollLoop(): void {
    this.stopPolling = runPollingConsumer(this.consumeOnce, DELIVERY_POLL_SECONDS);
  }
}

const runtime = new ClaudeCodeRuntime();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    runtime.stop();
    process.exit(0);
  });
}

runtime.start().catch((error) => {
  runtime.stop();
  console.error(error);
  process.exit(1);
});
