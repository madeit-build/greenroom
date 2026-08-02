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

// The shared client (connectSocket) already parses the frame and drops one
// that fails to parse before this is ever called; the anonymous fallback
// path below (connectAnonymous) parses its own raw frames the same way the
// pre-migration code did and calls this with the result, so both paths
// converge on an already-parsed BridgeEvent here.
async function handleEvent(payload: BridgeEvent): Promise<void> {
  const config = loadConfig();

  if (payload.type === "presence.updated" && resolveDisplayName(payload.presence.agent_handle) === UNRESOLVED_DISPLAY_NAME) {
    // Best-effort: a new identity may have minted after startup. Refresh once
    // so this (or at least the next) presence title resolves to a name
    // instead of falling back to the placeholder.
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

// Authenticates the socket the same way the frontend does: the token rides
// the Sec-WebSocket-Protocol subprotocol list (never a query param, so it
// stays out of access/proxy logs) and the handle is an ordinary query
// param. Delegating to connectSocket means this path inherits its
// exponential backoff and its stop-on-401/403 fix: a wrong or revoked
// credential no longer reconnects forever against a server that will never
// accept it (the live defect connectSocket's own tests were written
// against -- see src/greenroom-client/src/socket.ts). diagnostics is wired
// here so a raw transport error (a DNS failure, an aborted handshake,
// ECONNREFUSED) is visible in the diagnostics log even when the onStatus
// callback below doesn't get a chance to run before the process exits --
// bridge-daemon's own bridge-events.jsonl (event-log.ts) is a different,
// business-level log -- signal/reason/poke outcome per handled event -- and
// is unaffected either way.
//
// The onStatus mapping below restores behaviour the pre-migration code had
// and the first migration onto connectSocket silently dropped: pre-migration,
// a transport error wrote `{status:"error", error:<message>}` straight into
// the state file this daemon exposes to the browser's bridge-status API
// (src/agent_collab/bridge_runtime.py reads both `status` and `error` off
// it). connectSocket now carries that same message as `detail` on a
// "disconnected" status (see socket.ts's `lastErrorDetail`) instead of
// silently discarding it, and the two lines below are what turn a
// detail-bearing disconnect back into the "error" status the API and the
// browser already know how to render -- a plain "disconnected" with no
// error is left alone, since that is a normal, silent retry with nothing yet
// to report.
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

// No identity configured. Preserved behaviourally identical to the
// pre-migration code: no Sec-WebSocket-Protocol header, no ?handle= query
// param, and a fixed reconnect delay retried forever. Only a server running
// with AGENT_COLLAB_ANON_READ=true accepts this (see docs/operations.md and
// roster.ts's module comment in @greenroom/client) -- it is a deliberately
// supported, documented mode, not a degraded fallback, so it does not get
// connectSocket's backoff/stop-on-401 treatment: those exist for a *wrong*
// credential, and there is no credential here to be wrong. Refusing to
// start when no identity is configured (as a naive port of connectSocket's
// required handle/token would force) would break this documented mode, so
// this path deliberately keeps talking straight to `ws` instead of going
// through connectSocket.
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
    // Reschedules through connect(), not straight back into
    // connectAnonymous() -- matches the pre-migration code exactly, which
    // had one recursive entry point for every reconnect attempt regardless
    // of branch. That means config is re-read and the identity check
    // re-evaluated on every attempt: an operator who configures
    // AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE/_TOKEN on a running anonymous
    // daemon has it picked up on the very next reconnect, no restart
    // required. Once the authenticated branch below takes over, that
    // dynamic re-check no longer applies -- connectSocket owns its own
    // retry loop against the options it was first called with.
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
  // Best-effort only: warmRosterCache() never rejects, so an unreachable
  // HTTP API cannot stop the daemon from connecting to the websocket feed,
  // which is the only thing it actually depends on to function. Diagnostics
  // is what a failure here reaches instead of a console write -- roster.ts
  // is shared with the TUI, which cannot afford a stray stdout write.
  const diagnostics = createDiagnostics(config.diagnosticsPath);
  await warmRosterCache(config.apiBaseUrl, config.identityHandle, config.identityToken, diagnostics);
  connect();
}

main().catch((error) => {
  console.error("[bridge] unexpected startup error", error);
  process.exit(1);
});
