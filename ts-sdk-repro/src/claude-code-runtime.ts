import { currentIdentity, resolveIdentityForSlot } from "./identity.js";
import { deriveSlot, workspacePath } from "./slot.js";
import {
  buildClaudeCodeHeartbeatPayload,
  CLAUDE_CODE_METADATA_BASENAME,
  CLAUDE_CODE_METADATA_DIR,
  CLAUDE_CODE_METADATA_PATH,
  CLAUDE_CODE_HEARTBEAT_SECONDS,
  resolveClaudeCodeHostId,
  sendClaudeCodeHeartbeat
} from "./claude-code.js";
import {
  DELIVERY_STATUS_ACKNOWLEDGED,
  DELIVERY_STATUS_CLAIMED,
  HEARTBEAT_MODE_HEARTBEAT,
  HEARTBEAT_MODE_METADATA_RELOAD,
  HEARTBEAT_MODE_ONCE,
  HEARTBEAT_MODE_STARTUP,
} from "./constants.js";
import { runPollingConsumer, withInFlightGuard } from "./consumer-runner.js";
import { parseBooleanEnv, parseIntegerEnv } from "./env.js";
import { watch, type FSWatcher } from "node:fs";
import {
  acknowledgeDeliveryForHost,
  buildDeliveryActionPacketForHost,
  claimDeliveryForHost,
  releaseDeliveryForHost
} from "./helpers.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_DELIVERY_POLL_SECONDS", 5);
const AUTO_ACK = parseBooleanEnv("AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK", false);
const RUNTIME_ONCE = parseBooleanEnv("AGENT_COLLAB_CLAUDE_CODE_RUNTIME_ONCE", false);
const METADATA_RELOAD_DEBOUNCE_MS = 250;

class ClaudeCodeRuntime {
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stopPolling: (() => void) | null = null;
  private metadataWatcher: FSWatcher | null = null;
  private metadataReloadTimer: NodeJS.Timeout | null = null;

  private readonly consumeOnce = withInFlightGuard(async (): Promise<void> => {
    try {
      const hostId = await resolveClaudeCodeHostId();
      const delivery = await claimDeliveryForHost(currentIdentity().handle, hostId);
      if (!delivery) {
        return;
      }

      try {
        const packet = await buildDeliveryActionPacketForHost(currentIdentity().handle, hostId, delivery);
        if (!AUTO_ACK) {
          console.log(JSON.stringify({
            ok: true,
            mode: DELIVERY_STATUS_CLAIMED,
            host_id: hostId,
            packet
          }));
          return;
        }

        const acknowledged = await acknowledgeDeliveryForHost(currentIdentity().handle, hostId, delivery.id);
        console.log(JSON.stringify({
          ok: true,
          mode: DELIVERY_STATUS_ACKNOWLEDGED,
          host_id: hostId,
          packet,
          delivery: acknowledged
        }));
      } catch (error) {
        await releaseDeliveryForHost(currentIdentity().handle, hostId, delivery.id);
        throw error;
      }
    } catch (error) {
      console.error("Claude Code runtime delivery consume failed:", error);
    }
  });

  async start(): Promise<void> {
    await resolveIdentityForSlot(deriveSlot(workspacePath(), "claude-code"));
    await this.sendAndLogHeartbeat(RUNTIME_ONCE ? HEARTBEAT_MODE_ONCE : HEARTBEAT_MODE_STARTUP);

    if (RUNTIME_ONCE) {
      await this.consumeOnce();
      return;
    }

    this.startHeartbeatLoop();
    this.startMetadataWatcher();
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
    if (this.metadataWatcher) {
      this.metadataWatcher.close();
      this.metadataWatcher = null;
    }
    if (this.metadataReloadTimer) {
      clearTimeout(this.metadataReloadTimer);
      this.metadataReloadTimer = null;
    }
  }

  private async sendAndLogHeartbeat(
    mode:
      | typeof HEARTBEAT_MODE_STARTUP
      | typeof HEARTBEAT_MODE_HEARTBEAT
      | typeof HEARTBEAT_MODE_METADATA_RELOAD
      | typeof HEARTBEAT_MODE_ONCE
  ): Promise<void> {
    const record = await sendClaudeCodeHeartbeat();
    console.log(JSON.stringify({
      ok: true,
      mode,
      ...buildClaudeCodeHeartbeatPayload(record)
    }));
  }

  private startHeartbeatLoop(): void {
    const intervalMs = Math.max(5, CLAUDE_CODE_HEARTBEAT_SECONDS) * 1000;
    this.heartbeatTimer = setInterval(() => {
      void this.sendAndLogHeartbeat(HEARTBEAT_MODE_HEARTBEAT)
        .catch((error) => {
          console.error("Claude Code runtime heartbeat failed:", error);
        });
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private startMetadataWatcher(): void {
    if (!CLAUDE_CODE_METADATA_PATH || !CLAUDE_CODE_METADATA_DIR || !CLAUDE_CODE_METADATA_BASENAME) {
      return;
    }

    this.metadataWatcher = watch(CLAUDE_CODE_METADATA_DIR, (_eventType, filename) => {
      if (!filename || filename.toString() !== CLAUDE_CODE_METADATA_BASENAME) {
        return;
      }
      if (this.metadataReloadTimer) {
        clearTimeout(this.metadataReloadTimer);
      }
      this.metadataReloadTimer = setTimeout(() => {
        this.metadataReloadTimer = null;
        void this.sendAndLogHeartbeat(HEARTBEAT_MODE_METADATA_RELOAD)
          .catch((error) => {
            console.error("Claude Code runtime metadata reload heartbeat failed:", error);
          });
      }, METADATA_RELOAD_DEBOUNCE_MS);
      this.metadataReloadTimer.unref?.();
    });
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
