import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/state/workspace/context";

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
  onDeliveryChanged: () => void;
}

export function useLiveUpdates({ currentThreadId, agentName, onDeliveryChanged }: UseLiveUpdatesOptions): {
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
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    function connect(): void {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${window.location.host}/ws`);

      socket.onopen = () => {
        setConnectionStatus("live updates connected");
        socket?.send("ready");
      };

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
  }, [dispatch, queryClient]);

  return { connectionStatus };
}
