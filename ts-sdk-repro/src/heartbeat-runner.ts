import {
  HEARTBEAT_MODE_HEARTBEAT,
  HEARTBEAT_MODE_ONCE,
  HEARTBEAT_MODE_STARTUP,
} from "./constants.js";
import type { HostRegistrationRecord } from "./types.js";

type HeartbeatMode =
  | typeof HEARTBEAT_MODE_ONCE
  | typeof HEARTBEAT_MODE_STARTUP
  | typeof HEARTBEAT_MODE_HEARTBEAT;

type RunHeartbeatLoopOptions = {
  heartbeatOnce: boolean;
  heartbeatSeconds: number;
  sendHeartbeat: () => Promise<HostRegistrationRecord>;
  buildHeartbeatPayload: (record: HostRegistrationRecord) => Record<string, unknown>;
  onError: (error: unknown) => void;
};

export async function runHeartbeatLoop(options: RunHeartbeatLoopOptions): Promise<void> {
  let heartbeatTimer: NodeJS.Timeout | null = null;

  const stopHeartbeatLoop = (): void => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const logHeartbeat = (mode: HeartbeatMode, record: HostRegistrationRecord): void => {
    console.log(JSON.stringify({
      ok: true,
      mode,
      ...options.buildHeartbeatPayload(record)
    }));
  };

  const startHeartbeatLoop = (): void => {
    const intervalMs = Math.max(5, options.heartbeatSeconds) * 1000;
    heartbeatTimer = setInterval(() => {
      void options.sendHeartbeat()
        .then((record) => {
          logHeartbeat(HEARTBEAT_MODE_HEARTBEAT, record);
        })
        .catch((error) => {
          options.onError(error);
        });
    }, intervalMs);
    heartbeatTimer.unref?.();
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopHeartbeatLoop();
      process.exit(0);
    });
  }

  try {
    const record = await options.sendHeartbeat();
    logHeartbeat(options.heartbeatOnce ? HEARTBEAT_MODE_ONCE : HEARTBEAT_MODE_STARTUP, record);

    if (!options.heartbeatOnce) {
      startHeartbeatLoop();
    }
  } catch (error) {
    stopHeartbeatLoop();
    options.onError(error);
    process.exit(1);
  }
}
