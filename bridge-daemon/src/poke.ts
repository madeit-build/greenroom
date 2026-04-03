import { spawn } from "node:child_process";

import type { PokeMode } from "./config.js";
import type { BridgeEvent } from "./types.js";

export interface PokePayload {
  title: string;
  body: string;
  reason: string;
  signal: string;
  threadId: string | null;
  messageId: string | null;
  threadUrl: string | null;
  event: BridgeEvent;
}

export async function poke(payload: PokePayload, mode: PokeMode, command: string | null): Promise<void> {
  if (mode === "off" || !command) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn("bash", ["-lc", command], {
      env: {
        ...process.env,
        AGENT_COLLAB_BRIDGE_SIGNAL: payload.signal,
        AGENT_COLLAB_BRIDGE_REASON: payload.reason,
        AGENT_COLLAB_BRIDGE_TITLE: payload.title,
        AGENT_COLLAB_BRIDGE_BODY: payload.body,
        AGENT_COLLAB_BRIDGE_THREAD_ID: payload.threadId ?? "",
        AGENT_COLLAB_BRIDGE_MESSAGE_ID: payload.messageId ?? "",
        AGENT_COLLAB_BRIDGE_THREAD_URL: payload.threadUrl ?? "",
        AGENT_COLLAB_BRIDGE_EVENT_JSON: JSON.stringify(payload.event),
      },
      stdio: "ignore",
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`Poke command exited with code ${code ?? "unknown"}`));
    });
  });
}
