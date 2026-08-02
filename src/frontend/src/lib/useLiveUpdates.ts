import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/state/workspace/context";

// Must match the backend's WS_AUTH_SUBPROTOCOL (src/agent_collab/security.py)
// exactly -- it is the wire contract both ends agree on, not a secret. A
// token in a query string would leak into access/proxy logs; a browser sets
// this via `new WebSocket(url, [subprotocol, token])`, which the server
// reads back off the Sec-WebSocket-Protocol handshake header.
const WS_AUTH_SUBPROTOCOL = "greenroom.auth.v1";

export interface LiveMessagePayload {
  type?: string;
  thread?: { id: string };
  message?: { id?: string; author?: string };
}

export interface LiveMessageContext {
  invalidate: (queryKey: string[]) => void;
  currentThreadId: string | null;
  agentName: string;
  bumpUnread: (threadId: string) => void;
  setTarget: (messageId: string) => void;
  onDeliveryChanged: () => void;
}

export function handleLiveMessage(payload: LiveMessagePayload, ctx: LiveMessageContext): void {
  if (payload.type === "presence.updated" || payload.type === "presence.changed") {
    ctx.invalidate(["presence"]);
    // The set of live identities can change alongside presence (a newly
    // minted identity's first heartbeat is exactly this event) — the
    // identity roster (App.tsx resolves presence display names through it)
    // needs the same refresh signal, or a tab that was already open shows
    // that identity's handle in place of a name for the rest of the session.
    ctx.invalidate(["identities", "roster"]);
    return;
  }

  if (payload.type === "delivery.changed") {
    ctx.onDeliveryChanged();
    return;
  }

  if (payload.type === "thread.changed" || payload.type === "thread.resolved") {
    ctx.invalidate(["threads"]);
    if (ctx.currentThreadId) {
      ctx.invalidate(["thread", ctx.currentThreadId]);
      // Both events can change this thread's lineage answer: resolving carries
      // a decision, and a change can be a child thread splitting off it.
      ctx.invalidate(["thread-lineage", ctx.currentThreadId]);
    }
    return;
  }

  const threadId = payload.thread?.id;
  if (!threadId) {
    ctx.invalidate(["threads"]);
    return;
  }

  const author = (payload.message?.author || "").toLowerCase();
  if (threadId !== ctx.currentThreadId && author !== ctx.agentName.toLowerCase()) {
    ctx.bumpUnread(threadId);
  }

  ctx.invalidate(["threads"]);

  if (threadId === ctx.currentThreadId) {
    if (payload.message?.id) {
      ctx.setTarget(payload.message.id);
    }
    ctx.invalidate(["thread", threadId]);
  }
}

export interface UseLiveUpdatesOptions {
  currentThreadId: string | null;
  agentName: string;
  // The credential proves the socket the same way it proves an HTTP request;
  // handle is not a secret and travels as an ordinary query param (see the
  // backend docstring on websocket_endpoint for why token can't).
  identity: { handle: string | null; credential: string | null };
  onDeliveryChanged: () => void;
}

export function useLiveUpdates({ currentThreadId, agentName, identity, onDeliveryChanged }: UseLiveUpdatesOptions): {
  connectionStatus: string;
} {
  const queryClient = useQueryClient();
  const { dispatch } = useWorkspace();
  const [connectionStatus, setConnectionStatus] = useState("live updates connecting…");

  const currentThreadIdRef = useRef(currentThreadId);
  currentThreadIdRef.current = currentThreadId;
  const agentNameRef = useRef(agentName);
  agentNameRef.current = agentName;
  const onDeliveryChangedRef = useRef(onDeliveryChanged);
  onDeliveryChangedRef.current = onDeliveryChanged;

  useEffect(() => {
    // No handle yet (the cold-open gate hasn't let the shell mount) means
    // there is nothing to connect as.
    if (!identity.handle) {
      setConnectionStatus("live updates connecting…");
      return;
    }

    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    function connect(): void {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      const url = `${protocol}://${window.location.host}/ws?handle=${encodeURIComponent(identity.handle!)}`;
      // No credential yet (the upgrade case, or an anon-read instance with
      // nothing to prove) opens without the token subprotocol at all, rather
      // than offering a hollow one -- the server only echoes the sentinel
      // back if something was actually offered.
      socket = identity.credential ? new WebSocket(url, [WS_AUTH_SUBPROTOCOL, identity.credential]) : new WebSocket(url);

      socket.onopen = () => {
        setConnectionStatus("live updates connected");
        socket?.send("ready");
      };

      // A rejected handshake and a dropped connection look identical here by
      // design: a pre-accept `close(1008)` reaches a real browser as an HTTP
      // 403 handshake rejection, not a 1008 close frame (only TestClient
      // exposes that code directly), so there is no code to branch on. Every
      // failure just reconnects/degrades the same generic way.
      socket.onclose = () => {
        if (stopped) return;
        setConnectionStatus("live updates reconnecting…");
        reconnectTimer = setTimeout(connect, 1500);
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        const payload = JSON.parse(event.data) as LiveMessagePayload;
        handleLiveMessage(payload, {
          invalidate: (queryKey) => { queryClient.invalidateQueries({ queryKey }); },
          currentThreadId: currentThreadIdRef.current,
          agentName: agentNameRef.current,
          bumpUnread: (threadId) => dispatch({ type: "BUMP_UNREAD", threadId }),
          setTarget: (messageId) => dispatch({ type: "SET_TARGET_MESSAGE", messageId }),
          onDeliveryChanged: () => onDeliveryChangedRef.current(),
        });
      };
    }

    connect();

    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
    // Reconnects whenever the identity this socket authenticates as changes
    // -- most notably credential going from null to a fresh value once
    // first-use claim delivers one, so the socket that opened token-less
    // gets replaced by an authenticated one rather than staying anonymous
    // for the rest of the session.
  }, [dispatch, queryClient, identity.handle, identity.credential]);

  return { connectionStatus };
}
