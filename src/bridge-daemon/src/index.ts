import {
  connectSocket,
  createDiagnostics,
  UNRESOLVED_DISPLAY_NAME,
  refreshRoster,
  resolveDisplayName,
  warmRosterCache,
} from "@greenroom/client";
import WebSocket from "ws";

import { loadConfig } from "./config.js";
import { appendEventLog } from "./event-log.js";
import { deriveSignal } from "./heuristics.js";
import { notify } from "./notifier.js";
import { poke } from "./poke.js";
import { writeStateSnapshot } from "./state.js";
import type { BridgeEvent } from "./types.js";

const recentlyNotifiedAt = new Map<string, number>();
const recentlyPokedAt = new Map<string, number>();
const processedEventKeys = new Set<string>();

function buildThreadUrl(baseUrl: string, event: BridgeEvent): { threadId: string | null; messageId: string | null; threadUrl: string | null } {
  if (event.type === "message.created") {
    const url = new URL(baseUrl);
    url.searchParams.set("thread", event.thread.id);
    url.searchParams.set("message", event.message.id);
    return {
      threadId: event.thread.id,
      messageId: event.message.id,
      threadUrl: url.toString(),
    };
  }

  if (event.type === "thread.resolved") {
    const url = new URL(baseUrl);
    url.searchParams.set("thread", event.thread.id);
    return {
      threadId: event.thread.id,
      messageId: null,
      threadUrl: url.toString(),
    };
  }

  return {
    threadId: null,
    messageId: null,
    threadUrl: null,
  };
}

function shouldSendNotification(eventKey: string, cooldownMs: number): boolean {
  const now = Date.now();
  const lastSent = recentlyNotifiedAt.get(eventKey);
  if (lastSent && now - lastSent < cooldownMs) {
    return false;
  }
  recentlyNotifiedAt.set(eventKey, now);
  return true;
}

function shouldSendPoke(threadKey: string | null, cooldownMs: number): boolean {
  if (!threadKey) {
    return true;
  }
  const now = Date.now();
  const lastSent = recentlyPokedAt.get(threadKey);
  if (lastSent && now - lastSent < cooldownMs) {
    return false;
  }
  recentlyPokedAt.set(threadKey, now);
  return true;
}

async function writeBridgeState(
  config: ReturnType<typeof loadConfig>,
  snapshot: {
    status: "connecting" | "connected" | "disconnected" | "error";
    lastEventAt?: string | null;
    lastEventType?: string | null;
    lastSignal?: string | null;
    lastReason?: string | null;
    lastTitle?: string | null;
    lastPokeDeliveryStatus?: string | null;
    lastThreadUrl?: string | null;
    error?: string | null;
  },
): Promise<void> {
  await writeStateSnapshot(config.statePath, {
    agent_name: config.agentName,
    status: snapshot.status,
    websocket_url: config.websocketUrl,
    app_base_url: config.appBaseUrl,
    event_log_path: config.eventLogPath,
    config_path: config.configPath,
    state_path: config.statePath,
    notify_mode: config.notifyMode,
    poke_mode: config.pokeMode,
    notification_cooldown_ms: config.notificationCooldownMs,
    poke_cooldown_ms: config.pokeCooldownMs,
    direct_mention_names: config.directMentionNames,
    last_seen_at: new Date().toISOString(),
    last_event_at: snapshot.lastEventAt ?? null,
    last_event_type: snapshot.lastEventType ?? null,
    last_signal: snapshot.lastSignal ?? null,
    last_reason: snapshot.lastReason ?? null,
    last_title: snapshot.lastTitle ?? null,
    last_poke_delivery_status: snapshot.lastPokeDeliveryStatus ?? null,
    last_thread_url: snapshot.lastThreadUrl ?? null,
    error: snapshot.error ?? null,
  });
}

async function handleEvent(payload: BridgeEvent): Promise<void> {
  const config = loadConfig();

  if (payload.type === "presence.updated" && resolveDisplayName(payload.presence.agent_handle) === UNRESOLVED_DISPLAY_NAME) {
    // Best-effort refresh: a new identity may have minted after startup.
    try {
      await refreshRoster(config.apiBaseUrl, config.identityHandle, config.identityToken);
    } catch (error) {
      console.error("[bridge] failed to refresh identity roster", error);
    }
  }

  const derived = deriveSignal(payload, config.agentName, config.directMentionNames, resolveDisplayName);
  if (processedEventKeys.has(derived.eventKey)) {
    return;
  }
  processedEventKeys.add(derived.eventKey);

  const mayNotify = derived.shouldNotify && shouldSendNotification(derived.eventKey, config.notificationCooldownMs);
  const shouldPoke = derived.shouldPoke && shouldSendPoke(derived.threadKey, config.pokeCooldownMs);
  const target = buildThreadUrl(config.appBaseUrl, payload);
  let pokeDeliveryStatus: "skipped" | "delivered" | "failed" = "skipped";
  let pokeDeliveryError: string | null = null;

  console.log(`[bridge] ${payload.type} signal=${derived.signal} reason=${derived.reason}`);

  if (mayNotify) {
    await notify(
      {
        title: derived.title,
        body: derived.body,
      },
      config.notifyMode
    );
  }

  if (shouldPoke) {
    try {
      await poke(
        {
          title: derived.title,
          body: derived.body,
          reason: derived.reason,
          signal: derived.signal,
          threadId: target.threadId,
          messageId: target.messageId,
          threadUrl: target.threadUrl,
          event: payload,
        },
        config.pokeMode,
        config.pokeCommand
      );
      pokeDeliveryStatus = "delivered";
      console.log(`[bridge] poke delivered reason=${derived.reason}`);
    } catch (error) {
      pokeDeliveryStatus = "failed";
      pokeDeliveryError = error instanceof Error ? error.message : String(error);
      console.error("[bridge] poke failed", error);
    }
  }

  await appendEventLog(config.eventLogPath, {
    recorded_at: new Date().toISOString(),
    agent_name: config.agentName,
    event_key: derived.eventKey,
    event_type: payload.type,
    signal: derived.signal,
    reason: derived.reason,
    should_notify: mayNotify,
    should_poke: shouldPoke,
    poke_thread_key: derived.threadKey,
    poke_delivery_status: pokeDeliveryStatus,
    poke_delivery_error: pokeDeliveryError,
    title: derived.title,
    body: derived.body,
    thread_id: target.threadId,
    message_id: target.messageId,
    thread_url: target.threadUrl,
    payload,
  });

  await writeBridgeState(config, {
    status: "connected",
    lastEventAt: new Date().toISOString(),
    lastEventType: payload.type,
    lastSignal: derived.signal,
    lastReason: derived.reason,
    lastTitle: derived.title,
    lastPokeDeliveryStatus: pokeDeliveryStatus,
    lastThreadUrl: target.threadUrl,
  });
}

// The token rides the Sec-WebSocket-Protocol subprotocol list, never a query
// param, so it stays out of access and proxy logs.
function connectAuthenticated(config: ReturnType<typeof loadConfig>, identityHandle: string, identityToken: string): void {
  const diagnostics = createDiagnostics(config.diagnosticsPath);
  void writeBridgeState(config, { status: "connecting" });

  connectSocket(
    {
      websocketUrl: config.websocketUrl,
      handle: identityHandle,
      token: identityToken,
      initialDelayMs: config.reconnectDelayMs,
      diagnostics,
    },
    {
      onEvent: (event) => { void handleEvent(event); },
      onStatus: (status, detail) => {
        console.log(`[bridge] websocket ${status}${detail ? `: ${detail}` : ""}`);
        // A transport error must reach the state file's error field, since a
        // web UI reads it and would otherwise show a bare "disconnected"
        // with no cause. A disconnect with no detail is a normal, silent
        // retry with nothing to report.
        if (status === "unauthorized") {
          void writeBridgeState(loadConfig(), { status: "error", error: detail ?? "unauthorized" });
          return;
        }
        if (status === "disconnected" && detail) {
          void writeBridgeState(loadConfig(), { status: "error", error: detail });
          return;
        }
        void writeBridgeState(loadConfig(), { status, error: null });
      },
    }
  );
}

// The daemon supports an anonymous mode that only works when the server runs
// with AGENT_COLLAB_ANON_READ=true, so it must not refuse to start just
// because no identity is configured. This path talks straight to `ws`
// instead of connectSocket, since connectSocket's backoff/stop-on-401
// handling exists for a wrong credential and there is none here to be wrong.
function connectAnonymous(config: ReturnType<typeof loadConfig>): void {
  const socket = new WebSocket(config.websocketUrl);
  void writeBridgeState(config, { status: "connecting" });

  socket.on("open", () => {
    console.log("[bridge] websocket connected");
    void writeBridgeState(loadConfig(), { status: "connected" });
    socket.send("ready");
  });

  socket.on("message", async (rawPayload) => {
    let payload: BridgeEvent;
    try {
      payload = JSON.parse(rawPayload.toString()) as BridgeEvent;
    } catch (error) {
      console.error("[bridge] failed to parse event payload", error);
      return;
    }
    await handleEvent(payload);
  });

  socket.on("close", () => {
    console.log(`[bridge] websocket closed; reconnecting in ${config.reconnectDelayMs}ms`);
    void writeBridgeState(loadConfig(), { status: "disconnected" });
    // Reschedules through connect(), not connectAnonymous(), so config is
    // re-read each retry and a newly configured identity is picked up on the
    // next reconnect without a restart.
    setTimeout(connect, config.reconnectDelayMs);
  });

  socket.on("error", (error) => {
    console.error("[bridge] websocket error", error);
    void writeBridgeState(loadConfig(), {
      status: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

function connect(): void {
  const config = loadConfig();
  console.log(`[bridge] connecting to ${config.websocketUrl} as ${config.agentName}`);
  console.log(
    `[bridge] config statePath=${config.statePath} eventLogPath=${config.eventLogPath} ` +
    `notifyMode=${config.notifyMode} pokeMode=${config.pokeMode}`
  );

  if (config.identityHandle && config.identityToken) {
    connectAuthenticated(config, config.identityHandle, config.identityToken);
    return;
  }

  connectAnonymous(config);
}

async function main(): Promise<void> {
  const config = loadConfig();
  // warmRosterCache() never rejects, so an unreachable HTTP API cannot stop
  // the daemon from connecting to the websocket feed it actually depends on.
  const diagnostics = createDiagnostics(config.diagnosticsPath);
  await warmRosterCache(config.apiBaseUrl, config.identityHandle, config.identityToken, diagnostics);
  connect();
}

main().catch((error) => {
  console.error("[bridge] unexpected startup error", error);
  process.exit(1);
});
