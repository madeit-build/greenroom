import WebSocket from "ws";

import type { Diagnostics } from "./diagnostics.js";
import { WS_AUTH_SUBPROTOCOL } from "./protocol.js";
import type { GreenroomEvent } from "./types.js";

export type SocketStatus = "connecting" | "connected" | "disconnected" | "unauthorized";

export interface SocketHandlers {
  onEvent(event: GreenroomEvent): void;
  onStatus(status: SocketStatus, detail?: string): void;
}

export interface SocketOptions {
  websocketUrl: string;
  handle: string;
  token: string;
  initialDelayMs?: number;
  maxDelayMs?: number;
  // Optional: when present, every status change (and any transport error)
  // is mirrored here too, so a reconnect loop that never succeeds is still
  // readable from the log alone rather than only from a live handler.
  diagnostics?: Diagnostics;
  // Test seam. Production passes nothing and gets a real ws socket.
  createSocket?: (url: string, protocols: string[]) => WebSocket;
}

export interface SocketHandle {
  close(): void;
}

export function connectSocket(options: SocketOptions, handlers: SocketHandlers): SocketHandle {
  const initialDelayMs = options.initialDelayMs ?? 1000;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const create = options.createSocket ?? ((url, protocols) => new WebSocket(url, protocols));

  let delayMs = initialDelayMs;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let socket: WebSocket | null = null;

  function reportStatus(status: SocketStatus, detail?: string): void {
    handlers.onStatus(status, detail);
    options.diagnostics?.log("socket.status", { status, ...(detail ? { detail } : {}) });
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    reportStatus("disconnected");
    timer = setTimeout(open, delayMs);
    delayMs = Math.min(delayMs * 2, maxDelayMs);
  }

  function open(): void {
    if (stopped) return;
    timer = null;
    reportStatus("connecting");
    const url = `${options.websocketUrl}?handle=${encodeURIComponent(options.handle)}`;
    const next = create(url, [WS_AUTH_SUBPROTOCOL, options.token]);
    socket = next;

    next.on("open", () => {
      delayMs = initialDelayMs;
      reportStatus("connected");
      next.send("ready");
    });

    next.on("message", (raw: unknown) => {
      try {
        handlers.onEvent(JSON.parse(String(raw)) as GreenroomEvent);
      } catch {
        // A malformed frame is the server's problem, not a reason to drop
        // a working connection.
      }
    });

    // Auth refusal arrives as an HTTP response at handshake, never as a close
    // frame. `ws` only runs its own abort-and-close bookkeeping for
    // `unexpected-response` when *nothing* is listening for the event
    // (see node_modules/ws/lib/websocket.js, the `!websocket.emit(...)`
    // check before `abortHandshake`) -- attaching a listener here, which is
    // required to read the status code at all, silently opts this attempt
    // out of that cleanup. Without an explicit close() below, neither
    // `close` nor `error` would ever fire for it again: a refusal would
    // correctly stop retrying but leak the underlying request, and any
    // other unexpected status (a 500 during a deploy, say) would stall
    // forever with no reconnect ever scheduled, since scheduling only
    // happens from the `close` handler. Closing here turns both cases into
    // an ordinary `close`, which the handler below reacts to the same way
    // it reacts to any other disconnect -- reconnect unless `stopped`.
    next.on("unexpected-response", (_request: unknown, response: { statusCode?: number }) => {
      const statusCode = response.statusCode;
      options.diagnostics?.log("socket.unexpected-response", { statusCode });
      if (statusCode === 401 || statusCode === 403) {
        stopped = true;
        reportStatus("unauthorized", `handshake refused with ${statusCode}`);
      }
      next.close();
    });

    next.on("error", (error: Error) => {
      // Every path that reaches here -- a TCP-level connect failure, an
      // aborted handshake (including the explicit close() above), or a
      // protocol error on an already-open connection -- is followed by a
      // `close` from `ws` itself (verified against websocket.js: each of
      // those goes through either `emitErrorAndClose` or a `close()` call
      // that eventually emits `close`). The reconnect is scheduled from the
      // `close` handler below; scheduling it here too would double it. But
      // discarding the error outright, as the previous version of this code
      // did, means a reconnect loop that never succeeds leaves no trace of
      // why -- so it still gets logged.
      options.diagnostics?.log("socket.error", {
        message: error.message,
        code: (error as NodeJS.ErrnoException).code,
      });
    });

    next.on("close", () => {
      if (socket === next) socket = null;
      scheduleReconnect();
    });
  }

  open();

  return {
    close(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      socket?.close();
    },
  };
}
