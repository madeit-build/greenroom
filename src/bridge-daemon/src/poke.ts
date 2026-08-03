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

// A poke command is an arbitrary shell string from the operator's config, so
// it inherits the environment only after anything secret-looking is removed.
// The daemon's own bearer credential lives in
// AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN and has no business in a subprocess
// whose entire purpose is to hand a string to bash.
const SECRET_ENV_PATTERN = /token|secret|credential|password|api_?key/i;

export function buildPokeEnvironment(payload: PokePayload, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(source).filter(([key]) => !SECRET_ENV_PATTERN.test(key))
  );
  return {
    ...inherited,
    AGENT_COLLAB_BRIDGE_SIGNAL: payload.signal,
    AGENT_COLLAB_BRIDGE_REASON: payload.reason,
    AGENT_COLLAB_BRIDGE_TITLE: payload.title,
    AGENT_COLLAB_BRIDGE_BODY: payload.body,
    AGENT_COLLAB_BRIDGE_THREAD_ID: payload.threadId ?? "",
    AGENT_COLLAB_BRIDGE_MESSAGE_ID: payload.messageId ?? "",
    AGENT_COLLAB_BRIDGE_THREAD_URL: payload.threadUrl ?? "",
    AGENT_COLLAB_BRIDGE_EVENT_JSON: JSON.stringify(payload.event),
    AGENT_COLLAB_BRIDGE_MESSAGE_AUTHOR:
      payload.event.type === "message.created" ? payload.event.message.author : "",
    AGENT_COLLAB_BRIDGE_MESSAGE_SUMMARY:
      payload.event.type === "message.created" ? payload.event.message.summary ?? "" : "",
    AGENT_COLLAB_BRIDGE_MESSAGE_DETAILS:
      payload.event.type === "message.created" ? payload.event.message.details ?? "" : "",
    AGENT_COLLAB_BRIDGE_MESSAGE_ACTION_REQUESTED:
      payload.event.type === "message.created" ? payload.event.message.action_requested ?? "" : "",
  };
}

export async function poke(payload: PokePayload, mode: PokeMode, command: string | null): Promise<void> {
  if (mode === "off" || !command) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn("bash", ["-lc", command], {
      env: buildPokeEnvironment(payload),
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
