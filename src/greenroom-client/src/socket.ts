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
  // Every status change and transport error mirrors here too, so a reconnect
  // loop that never succeeds is still readable from the log alone.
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
  // Carried onto the "disconnected" status that follows it, so a caller
  // downstream of onStatus can recover why the connection dropped, not just
  // that it did. Reset on every new attempt and on a successful open, so a
  // stale message never attaches to an unrelated later disconnect.
  let lastErrorDetail: string | undefined;

  function reportStatus(status: SocketStatus, detail?: string): void {
    handlers.onStatus(status, detail);
    options.diagnostics?.log("socket.status", { status, ...(detail ? { detail } : {}) });
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    reportStatus("disconnected", lastErrorDetail);
    lastErrorDetail = undefined;
    timer = setTimeout(open, delayMs);
    delayMs = Math.min(delayMs * 2, maxDelayMs);
  }

  function open(): void {
    if (stopped) return;
    timer = null;
    lastErrorDetail = undefined;
    reportStatus("connecting");
    // The token rides the subprotocol list, never the URL, because a URL
    // would leak it into access and proxy logs.
    const url = `${options.websocketUrl}?handle=${encodeURIComponent(options.handle)}`;
    const next = create(url, [WS_AUTH_SUBPROTOCOL, options.token]);
    socket = next;

    next.on("open", () => {
      delayMs = initialDelayMs;
      lastErrorDetail = undefined;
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

    // ws only calls its own abortHandshake cleanup for unexpected-response
    // when nothing is listening for the event, so attaching this listener
    // (required to read the status code) disables that cleanup path. Without
    // the unconditional close() below, a non-401/403 response would hang
    // forever with no error and no reconnect ever scheduled.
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
      // Every path that reaches here is followed by a `close` from ws itself,
      // which is where the reconnect is scheduled, so this only logs and
      // remembers the message. It is remembered (not just logged) so the
      // "disconnected" status the close handler reports next can carry it as
      // `detail`, instead of leaving callers downstream of onStatus with no
      // way to know why.
      lastErrorDetail = error.message;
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
