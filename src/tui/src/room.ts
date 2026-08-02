import {
  connectSocket, listMessagesAfter as apiListMessagesAfter, listPresence as apiListPresence,
  listThreads as apiListThreads, refreshRoster,
  type ApiOptions, type Diagnostics, type GreenroomEvent, type MessageRecord, type PresenceRecord,
  type SocketHandle, type SocketHandlers, type SocketOptions, type SocketStatus, type ThreadMessagesAfterResponse,
  type ThreadRecord,
} from "@greenroom/client";

// Matches the `limit` ceiling FastAPI enforces on GET /threads/{id}/messages
// (`Query(default=200, ge=1, le=200)`, src/agent_collab/main.py:699) and the
// `limit=200` the shared client already hardcodes onto that call
// (src/greenroom-client/src/api.ts:81). Windowing the feed to the same
// number the server will ever hand back in one page means the cap never
// throws away anything a single fetch could have returned anyway.
export const MAX_FEED_MESSAGES = 200;

// GET /identities row, trimmed to what the header actually renders (handle
// -> display name, plus an avatar for later). Deliberately not the full
// IdentityRecord from @greenroom/client/types.js -- that type carries
// provisional/created_at/renamed_at/last_seen_slot, none of which a roster
// dot needs, and refreshRoster() (src/greenroom-client/src/roster.ts) only
// ever returns this trimmed shape.
export interface RosterEntry {
  handle: string;
  display_name: string;
  avatar: string | null;
}

export interface RoomState {
  status: SocketStatus;
  presence: PresenceRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  messages: MessageRecord[];
  error: string | null;
  // Extends the brief's literal RoomState -- see room.ts's module comment
  // below for why this earns its place instead of living outside the store.
  identities: RosterEntry[];
}

export interface RoomDeps {
  options: { apiBaseUrl: string; handle: string; token: string };
  websocketUrl: string;
  listPresence(options: ApiOptions): Promise<PresenceRecord[]>;
  listThreads(options: ApiOptions): Promise<ThreadRecord[]>;
  listMessagesAfter(
    options: ApiOptions, threadId: string, after?: string | null
  ): Promise<ThreadMessagesAfterResponse>;
  connect(options: SocketOptions, handlers: SocketHandlers): SocketHandle;
  // Optional: the room.test.ts fixture (the plan's own fixed test, Task
  // 8 Step 2) never supplies this or `diagnostics`, so both must degrade to
  // "do nothing" rather than throw when absent.
  listIdentities?(options: ApiOptions): Promise<RosterEntry[]>;
  diagnostics?: Diagnostics;
}

export interface Room {
  subscribe(fn: (state: RoomState) => void): () => void;
  getState(): RoomState;
  // Not in the brief's literal Interfaces block, but its own room.test.ts
  // (Task 8 Step 2) calls room.openThread(...) directly, and the brief's
  // task list says Task 12 ("Thread switching and the read cursor") adds
  // more methods to this same object. The tests are the requirement here:
  // openThread is part of the surface starting now, and later tasks should
  // keep extending this Room interface rather than inventing a parallel one.
  openThread(threadId: string): void;
  close(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function initialState(): RoomState {
  return {
    status: "connecting",
    presence: [],
    threads: [],
    activeThreadId: null,
    messages: [],
    error: null,
    identities: [],
  };
}

// A plain observable store: all state and every side effect (fetches, the
// socket, the roster cache) live here so Header/App/the feed can stay pure
// functions of RoomState. See the module-level notes on `RoomState.identities`
// and the reconnect/refetch logic below for the judgment calls this makes.
export function createRoom(deps: RoomDeps): Room {
  const apiOptions: ApiOptions = {
    apiBaseUrl: deps.options.apiBaseUrl,
    handle: deps.options.handle,
    token: deps.options.token,
    diagnostics: deps.diagnostics,
  };

  let state = initialState();
  let closed = false;
  let lastMessageId: string | null = null;
  let missedEventsSinceConnected = false;
  const subscribers = new Set<(state: RoomState) => void>();

  function setState(patch: Partial<RoomState>): void {
    if (closed) return;
    // Every transition replaces the state object wholesale (not a mutation)
    // so `getState()` callers and Ink's `useState` can rely on identity
    // comparison. At this scale -- a feed capped at 200 messages, a roster
    // of at most a few dozen agents, chat-speed event traffic rather than a
    // high-frequency stream -- a full-tree Ink re-render per frame is cheap;
    // Ink diffs its own virtual terminal buffer and only repaints changed
    // cells, so this does not translate into flicker. Revisit only if a
    // later task adds something that emits at much higher frequency than a
    // human or agent typing (e.g. sub-second presence heartbeats).
    state = { ...state, ...patch };
    for (const subscriber of subscribers) subscriber(state);
  }

  async function loadPresence(): Promise<void> {
    try {
      const presence = await deps.listPresence(apiOptions);
      setState({ presence });
    } catch (error) {
      deps.diagnostics?.log("room.presence.load_failed", { message: errorMessage(error) });
      // Reads degrade: a failed presence fetch leaves the roster stale, not
      // the whole app broken. `error` is left alone here so a presence
      // hiccup does not stomp a more specific error already on screen.
    }
  }

  async function loadThreads(): Promise<void> {
    try {
      const threads = await deps.listThreads(apiOptions);
      setState({ threads });
    } catch (error) {
      deps.diagnostics?.log("room.threads.load_failed", { message: errorMessage(error) });
    }
  }

  async function loadIdentities(): Promise<void> {
    if (!deps.listIdentities) return;
    try {
      const identities = await deps.listIdentities(apiOptions);
      setState({ identities });
    } catch (error) {
      deps.diagnostics?.log("room.identities.load_failed", { message: errorMessage(error) });
      // Degrade to raw handles: Header falls back to showing agent_handle
      // when a handle has no matching roster entry (see Header.tsx).
    }
  }

  async function loadMessages(threadId: string, after: string | null): Promise<void> {
    try {
      const response = await deps.listMessagesAfter(apiOptions, threadId, after);
      // The active thread may have changed (or the room may have closed)
      // while this was in flight; a stale response must never land on top
      // of whatever the user has since switched to.
      if (closed || state.activeThreadId !== threadId) return;
      const merged = after === null
        ? response.messages
        : [...state.messages, ...response.messages.filter(
          (message) => !state.messages.some((existing) => existing.id === message.id)
        )];
      const windowed = merged.slice(-MAX_FEED_MESSAGES);
      lastMessageId = windowed.at(-1)?.id ?? lastMessageId;
      setState({ messages: windowed, error: null });
    } catch (error) {
      if (closed || state.activeThreadId !== threadId) return;
      deps.diagnostics?.log("room.messages.load_failed", { threadId, message: errorMessage(error) });
      setState({ error: `could not load messages for this thread` });
    }
  }

  // A reconnect is a fresh handshake, not a resumed session -- any
  // thread.changed/presence.changed/host.changed/delivery.changed broadcast
  // sent while disconnected is simply gone, and there is no "changes since
  // X" API for threads or presence to recover it with. So on reconnect this
  // refetches both wholesale. Messages are the one exception: GET
  // /threads/{id}/messages takes a cursor (`after`), so the active thread's
  // feed catches up precisely instead of re-fetching everything, using the
  // id of the last message this store actually saw as the cursor.
  async function refreshAfterReconnect(): Promise<void> {
    await Promise.allSettled([loadPresence(), loadThreads(), loadIdentities()]);
    if (state.activeThreadId) {
      await loadMessages(state.activeThreadId, lastMessageId);
    }
  }

  function handleStatus(status: SocketStatus, detail?: string): void {
    // Required by the brief's Interfaces block: every status change reaches
    // the log, independent of whatever the underlying connectSocket() also
    // logs under "socket.status" when it is handed its own `diagnostics`.
    // The two are intentionally not deduplicated -- this event is scoped to
    // the room store's own view of the connection, the socket layer's is
    // scoped to the transport, and each is cheap to append.
    deps.diagnostics?.log("room.status", { status, ...(detail ? { detail } : {}) });
    setState({ status, error: status === "unauthorized" ? (detail ?? "not authorized") : null });
    // NOT `state.status === "disconnected"` measured at this instant: verified
    // live against connectSocket()'s actual retry loop (socket.ts), every
    // retry attempt reports disconnected, then connecting, then either
    // connected or disconnected again -- so by the time "connected" arrives,
    // the *immediately preceding* status is always "connecting", never
    // "disconnected", and a same-instant comparison never fires. This flag
    // instead remembers "did we drop at any point since we were last
    // connected", across however many failed retries happened in between.
    if (status === "disconnected") {
      missedEventsSinceConnected = true;
    } else if (status === "connected" && missedEventsSinceConnected) {
      missedEventsSinceConnected = false;
      void refreshAfterReconnect();
    }
  }

  function handleEvent(event: GreenroomEvent): void {
    switch (event.type) {
      case "message.created": {
        // The thread payload on this event is the six-field
        // ThreadEventSummary the server hand-builds (main.py:148-162), not a
        // full ThreadRecord -- only `.id` is read here, on purpose.
        if (event.thread.id !== state.activeThreadId) return;
        if (state.messages.some((message) => message.id === event.message.id)) return;
        const messages = [...state.messages, event.message].slice(-MAX_FEED_MESSAGES);
        lastMessageId = event.message.id;
        setState({ messages });
        return;
      }
      case "thread.changed": {
        void loadThreads();
        return;
      }
      case "thread.resolved": {
        // broadcast_thread_resolved always sends thread.changed immediately
        // after this event, in the same await chain (main.py:166-182), so a
        // second refetch here would just double the round trip for every
        // resolve. Nothing else in this event's payload (resolved_at,
        // resolution_note) is read by RoomState today.
        return;
      }
      case "presence.updated": {
        const updated = event.presence;
        const known = state.presence.some((entry) => entry.agent_handle === updated.agent_handle);
        const presence = known
          ? state.presence.map((entry) => (entry.agent_handle === updated.agent_handle ? updated : entry))
          : [...state.presence, updated];
        setState({ presence });
        // presence.updated never carries a display name (PresenceRecord has
        // no such field) -- only refresh the roster when this handle is one
        // we cannot already resolve, so a routine heartbeat from a known
        // agent never triggers an extra GET /identities.
        if (!state.identities.some((identity) => identity.handle === updated.agent_handle)) {
          void loadIdentities();
        }
        return;
      }
      case "presence.changed": {
        // broadcast_presence_change() has exactly one call site in the
        // server, from inside broadcast_presence_updated() right after the
        // presence.updated broadcast (main.py:185-187) -- so by the time
        // this arrives, the merge above has already applied. Refetching the
        // whole roster here too would double a call that can fire as often
        // as agents heartbeat. If a future server change ever emits
        // presence.changed on its own, this would go stale silently; that
        // tradeoff is accepted for the chattiness this avoids today.
        return;
      }
      case "host.changed":
      case "delivery.changed": {
        // Neither host slots nor deliveries are part of RoomState in this
        // task -- nothing to invalidate yet. Left as explicit no-ops so a
        // later task that adds that state has an obvious place to wire in.
        return;
      }
      default:
        return;
    }
  }

  const socketHandle = deps.connect(
    {
      websocketUrl: deps.websocketUrl,
      handle: deps.options.handle,
      token: deps.options.token,
      diagnostics: deps.diagnostics,
    },
    { onEvent: handleEvent, onStatus: handleStatus }
  );

  void loadPresence();
  void loadThreads();
  void loadIdentities();

  return {
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    getState() {
      return state;
    },
    openThread(threadId) {
      lastMessageId = null;
      setState({ activeThreadId: threadId, messages: [], error: null });
      deps.diagnostics?.log("room.thread.opened", { threadId });
      void loadMessages(threadId, null);
    },
    close() {
      closed = true;
      socketHandle.close();
    },
  };
}

export function realRoomDeps(
  config: { apiBaseUrl: string; websocketUrl: string },
  credential: { handle: string; secret: string },
  diagnostics: Diagnostics
): RoomDeps {
  return {
    options: { apiBaseUrl: config.apiBaseUrl, handle: credential.handle, token: credential.secret },
    websocketUrl: config.websocketUrl,
    listPresence: apiListPresence,
    listThreads: apiListThreads,
    listMessagesAfter: apiListMessagesAfter,
    connect: connectSocket,
    listIdentities: (options) => refreshRoster(options.apiBaseUrl, options.handle, options.token),
    diagnostics,
  };
}
