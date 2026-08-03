import {
  ApiError, connectSocket, createThread as apiCreateThread, decideThread as apiDecideThread,
  firstLine, getThread as apiGetThread,
  listMessagesAfter as apiListMessagesAfter, listPresence as apiListPresence, listThreads as apiListThreads,
  markThreadRead as apiMarkThreadRead, postMessage as apiPostMessage, refreshRoster,
  type ApiOptions, type Diagnostics, type GreenroomEvent, type MessageCreatedResponse, type MessageIntent, type MessageRecord,
  type PresenceRecord, type SocketHandle, type SocketHandlers, type SocketOptions, type SocketStatus,
  type ThreadDetail, type ThreadMessagesAfterResponse, type ThreadRecord,
} from "@greenroom/client";

import { clampOffset } from "./scrollback.js";

// Caps the feed client-side since GET /threads/{id} returns every message
// for a thread, unbounded. 200 here is coincidentally the same number as the
// unrelated server-enforced limit on the cursor catch-up endpoint.
export const MAX_FEED_MESSAGES = 200;

// Presence is the one read with no push path back to a resting state. The
// server decides online/offline at read time against a TTL that defaults to 45
// seconds, and presence.updated only fires on a heartbeat, which always means
// online. An agent that stops heartbeating sends nothing, so a refetch is the
// only way to observe it leaving. Kept well under the TTL so a departure shows
// up within roughly one interval of the server agreeing it happened.
export const PRESENCE_REFRESH_INTERVAL_MS = 15_000;

// Trimmed to what the header renders, not the full IdentityRecord, which
// carries fields no roster dot needs.
export interface RosterEntry {
  handle: string;
  display_name: string;
  avatar: string | null;
}

// One field instead of one boolean per modal, so two modals can never be
// open at once by construction - a boolean-per-modal design would let that
// happen and leave Escape/Enter ambiguous about which one they apply to.
export type RoomModal = "none" | "threadPicker" | "confirmDecision" | "newThread";

export interface RoomState {
  status: SocketStatus;
  presence: PresenceRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  messages: MessageRecord[];
  error: string | null;
  identities: RosterEntry[];
  // True for exactly one in-flight reply() or decideWithLatest() call at a
  // time; the two never overlap since each is only reachable from its own
  // modal. Composer and ConfirmDecision both read this as their `busy` prop.
  pending: boolean;
  modal: RoomModal;
  // Session-only "have I looked at this" snapshot, not the server's read
  // cursor - there's no GET for that, so this is the honest substitute. It
  // resets every restart and reads as unread for threads this session never
  // opened, even if another client already read them.
  readCounts: Record<string, number>;
  // Names in the last successful send that reached nobody. The server has
  // always known this; nothing ever showed it, which is how a message
  // addressed to a misspelled name is lost in silence. Empty means every name
  // found a holder, NOT that anyone was notified -- a message naming nobody
  // has nothing to report.
  unresolvedMentions: string[];
  // How many messages back from the newest the feed is pinned. 0 follows the
  // live tail. Lives here rather than in Feed because the rule that keeps a
  // scrolled-back view anchored has to run wherever messages are appended.
  scrollOffset: number;
}

export interface RoomDeps {
  options: { apiBaseUrl: string; handle: string; token: string };
  websocketUrl: string;
  listPresence(options: ApiOptions): Promise<PresenceRecord[]>;
  listThreads(options: ApiOptions): Promise<ThreadRecord[]>;
  // Used for the initial load of a thread, not listMessagesAfter below - see
  // loadInitialMessages for why.
  getThread(options: ApiOptions, threadId: string): Promise<ThreadDetail>;
  // Cursor catch-up only. Without a cursor this endpoint returns the oldest
  // 200 messages, not the newest, so it's wrong for an initial load but
  // right for walking forward from a known point.
  listMessagesAfter(
    options: ApiOptions, threadId: string, after: string
  ): Promise<ThreadMessagesAfterResponse>;
  connect(options: SocketOptions, handlers: SocketHandlers): SocketHandle;
  postMessage(
    options: ApiOptions, threadId: string, body: { details: string; intent: MessageIntent }
  ): Promise<MessageCreatedResponse>;
  markThreadRead(options: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void>;
  // POST /threads/{id}/decision, never the deprecated /resolve, which
  // rejects mutating a thread that already has a decision.
  decideThread(options: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord>;
  // `summary` is required server-side; startThread derives it with
  // `firstLine`, the same rule the server uses for message headlines.
  createThread(options: ApiOptions, body: { topic: string; summary: string }): Promise<ThreadRecord>;
  // Optional, along with `diagnostics` below - both must degrade to "do
  // nothing" rather than throw when absent.
  listIdentities?(options: ApiOptions): Promise<RosterEntry[]>;
  diagnostics?: Diagnostics;
}

export interface Room {
  subscribe(fn: (state: RoomState) => void): () => void;
  getState(): RoomState;
  openThread(threadId: string): void;
  openOverlay(): void;
  // Does not take the message to quote - RoomView reads
  // `state.messages.at(-1)` fresh on every render instead.
  openConfirmDecision(): void;
  // Also clears any pending thread from a previous abandoned attempt, so ^n
  // always starts clean instead of silently resuming it.
  openNewThread(): void;
  closeModal(): void;
  // Never sends `summary` - the server derives the delivery headline itself,
  // so it's never authored twice. A failed reply updates `state.error`/
  // `state.pending` before rejecting, so callers don't have to catch.
  reply(details: string, intent: MessageIntent): Promise<void>;
  // Two independent calls, no transaction: creates the thread, then posts
  // its first message. See the implementation for what happens on each of
  // the two ways this can fail.
  startThread(topic: string, details: string, intent: MessageIntent): Promise<void>;
  // Names `state.messages.at(-1)` as the thread's decision - the newest
  // message this client's own view has, not necessarily the server's true
  // latest.
  decideWithLatest(): Promise<void>;
  // `count` is a page size the view computes from how many messages actually
  // fit on screen, since the store has no idea how tall the terminal is.
  scrollUp(count: number): void;
  scrollDown(count: number): void;
  scrollToBottom(): void;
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
    pending: false,
    modal: "none",
    readCounts: {},
    scrollOffset: 0,
    unresolvedMentions: [],
  };
}

// A 409 here carries an object detail (`{message, decision_message_id}`),
// while a 422 carries a plain string - this is the one place that has to
// handle both shapes rather than risking `[object Object]`.
function replyErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.detail;
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object" && "message" in detail && typeof (detail as { message: unknown }).message === "string") {
      return (detail as { message: string }).message;
    }
    return error.message;
  }
  return errorMessage(error);
}

// Unlike reply()'s 409, decide_thread's errors always carry a plain string
// detail, so this is simpler than replyErrorMessage rather than a copy of it.
function decideErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.detail;
    if (typeof detail === "string") return detail;
    return error.message;
  }
  return errorMessage(error);
}

// A plain observable store: all state and every side effect (fetches, the
// socket, the roster cache) live here so the UI components can stay pure
// functions of RoomState.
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
  // Remembers a created-but-not-yet-posted-to thread so a retried
  // startThread() skips createThread and only retries postMessage. Cleared
  // when postMessage succeeds or when openNewThread() starts a fresh attempt.
  let pendingThreadId: string | null = null;
  const subscribers = new Set<(state: RoomState) => void>();

  function setState(patch: Partial<RoomState>): void {
    if (closed) return;
    // Replaces the state object wholesale so callers can rely on identity
    // comparison. Ink diffs its own virtual terminal buffer, so a full-tree
    // re-render at this scale (a 200-message feed, chat-speed events) stays
    // cheap.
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

  // The one deliberate exception to this file's "writes throw" convention:
  // marking read is bookkeeping, not a gate, so a failure here is logged and
  // dropped rather than surfaced as state.error.
  async function markRead(threadId: string, lastReadMessageId: string | null): Promise<void> {
    try {
      await deps.markThreadRead(apiOptions, threadId, lastReadMessageId);
    } catch (error) {
      deps.diagnostics?.log("room.thread.read_failed", { threadId, message: errorMessage(error) });
    }
  }

  // Uses GET /threads/{id}, which returns every message unbounded and
  // ascending, rather than the cursor-less /messages endpoint whose own
  // `LIMIT 200` would return the oldest 200 messages of a long thread
  // instead of the newest.
  async function loadInitialMessages(threadId: string): Promise<void> {
    try {
      const detail = await deps.getThread(apiOptions, threadId);
      // The active thread may have changed, or the room may have closed,
      // while this was in flight - a stale response must never land on top
      // of whatever the user has since switched to.
      if (closed || state.activeThreadId !== threadId) return;
      // Composer can post before this fetch resolves, so a locally-appended
      // message may already be in `state.messages` by the time this lands.
      // Merge instead of replacing wholesale, or a reply just sent would be
      // silently erased.
      const merged = [...detail.messages, ...state.messages.filter(
        (existing) => !detail.messages.some((fetched) => fetched.id === existing.id)
      )];
      const windowed = merged.slice(-MAX_FEED_MESSAGES);
      lastMessageId = windowed.at(-1)?.id ?? lastMessageId;
      setState({ messages: windowed, error: null });
      // Uses the newest id known at this point (or null for an empty
      // thread), now genuinely the thread's true newest message rather than
      // wherever a 200-message ascending page happened to end.
      void markRead(threadId, windowed.at(-1)?.id ?? null);
    } catch (error) {
      if (closed || state.activeThreadId !== threadId) return;
      deps.diagnostics?.log("room.messages.load_failed", { threadId, message: errorMessage(error) });
      setState({ error: `could not load messages for this thread` });
    }
  }

  // Cursor catch-up only, used once `lastMessageId` is known - the no-cursor
  // case is loadInitialMessages' job instead.
  async function loadMessagesAfter(threadId: string, after: string): Promise<void> {
    try {
      const response = await deps.listMessagesAfter(apiOptions, threadId, after);
      if (closed || state.activeThreadId !== threadId) return;
      const fresh = response.messages.filter(
        (message) => !state.messages.some((existing) => existing.id === message.id)
      );
      const merged = [...state.messages, ...fresh];
      const windowed = merged.slice(-MAX_FEED_MESSAGES);
      lastMessageId = windowed.at(-1)?.id ?? lastMessageId;
      // A reconnect can deliver a whole backlog at once. Same anchoring rule as
      // a single live append, just shifted by the size of the catch-up.
      setState({
        messages: windowed,
        error: null,
        scrollOffset: offsetAfterAppending(fresh.length, windowed.length),
      });
    } catch (error) {
      if (closed || state.activeThreadId !== threadId) return;
      deps.diagnostics?.log("room.messages.load_failed", { threadId, message: errorMessage(error) });
      setState({ error: `could not load messages for this thread` });
    }
  }

  // Never sends `summary` - the server derives the delivery headline itself,
  // so a client-authored one would duplicate it in the UI. The "no active
  // thread" guard lives inside the try so every failure path reaches the
  // same logging and error handling.
  async function reply(details: string, intent: MessageIntent): Promise<void> {
    const threadId = state.activeThreadId;
    try {
      if (!threadId) {
        throw new Error("no active thread to reply in");
      }
      setState({ pending: true });
      const message = await deps.postMessage(apiOptions, threadId, { details, intent });
      // Order-independent: if the message.created broadcast for this same
      // message already landed, appendMessageIfNew's id check makes this a
      // no-op rather than a second row.
      appendMessageIfNew(threadId, message);
      // `pending` always clears since it tracks this request's own
      // lifecycle, not which thread is displayed - but `error: null` is
      // skipped on a stale settle, since it belongs only to whichever
      // thread is now active.
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      setState({ pending: false, error: null, unresolvedMentions: message.unresolved_mentions ?? [] });
    } catch (error) {
      // Never logs the message body or token, only enough to diagnose that
      // a reply failed and against which thread. Logged and rethrown
      // unconditionally, since "a reply failed" is a fact about this
      // request regardless of which thread is on screen when it settles.
      deps.diagnostics?.log("room.reply.failed", {
        threadId, status: error instanceof ApiError ? error.status : undefined,
      });
      // A stale settle must not overwrite the now-active thread's own
      // state.error with a failure message about a thread nobody is
      // looking at anymore.
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        throw error;
      }
      setState({ pending: false, error: replyErrorMessage(error) });
      throw error;
    }
  }

  // Two calls, no transaction. If postMessage fails after createThread
  // succeeded the thread already exists, so it opens immediately rather than
  // being stranded invisible; pendingThreadId then makes a retry skip
  // createThread, so repeated failures never duplicate a thread.
  async function startThread(topic: string, details: string, intent: MessageIntent): Promise<void> {
    setState({ pending: true });
    let threadId = pendingThreadId;
    if (!threadId) {
      try {
        const created = await deps.createThread(apiOptions, { topic, summary: firstLine(details) });
        threadId = created.id;
        pendingThreadId = threadId;
        // Bypasses openThread() since a freshly created thread's message
        // count is already known locally, not worth a round trip to
        // rediscover.
        lastMessageId = null;
        setState({
          threads: [created, ...state.threads],
          activeThreadId: threadId,
          messages: [],
          error: null,
        });
        deps.diagnostics?.log("room.thread.opened", { threadId });
      } catch (error) {
        // Reuses replyErrorMessage - createThread's failures carry the same
        // string-or-object detail shapes reply()'s errors do.
        deps.diagnostics?.log("room.startThread.create_failed", {
          status: error instanceof ApiError ? error.status : undefined,
        });
        setState({ pending: false, error: replyErrorMessage(error) });
        throw error;
      }
    }
    try {
      const message = await deps.postMessage(apiOptions, threadId, { details, intent });
      // Fully done: the next startThread() call must createThread again,
      // not resume this one.
      pendingThreadId = null;
      appendMessageIfNew(threadId, message);
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      // The human who just authored this thread's first message has, by
      // construction, already read up to it, so 1 is the true count, not a
      // guess.
      setState({
        pending: false, error: null, modal: "none",
        readCounts: { ...state.readCounts, [threadId]: 1 },
        unresolvedMentions: message.unresolved_mentions ?? [],
      });
      void markRead(threadId, message.id);
    } catch (error) {
      deps.diagnostics?.log("room.startThread.post_failed", {
        threadId, status: error instanceof ApiError ? error.status : undefined,
      });
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        throw error;
      }
      setState({ pending: false, error: replyErrorMessage(error) });
      throw error;
    }
  }

  // Names `state.messages.at(-1)` - this client's own view of the newest
  // message - as the thread's decision, via POST /threads/{id}/decision.
  async function decideWithLatest(): Promise<void> {
    const threadId = state.activeThreadId;
    const messageId = state.messages.at(-1)?.id ?? null;
    try {
      if (!threadId) {
        throw new Error("no active thread to decide");
      }
      if (!messageId) {
        throw new Error("nothing to decide with");
      }
      setState({ pending: true });
      const thread = await deps.decideThread(apiOptions, threadId, messageId);
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      // Updates state.threads immediately from the response instead of
      // waiting on the thread.changed broadcast this endpoint also fires,
      // so the decided banner appears instantly instead of lagging one
      // socket round trip behind.
      const threads = state.threads.map((existing) => (existing.id === thread.id ? thread : existing));
      setState({ pending: false, error: null, threads, modal: "none" });
    } catch (error) {
      deps.diagnostics?.log("room.decide.failed", {
        threadId, status: error instanceof ApiError ? error.status : undefined,
      });
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        throw error;
      }
      // `modal` is deliberately left alone here, unlike the success branch -
      // a failing decide leaves ConfirmDecision mounted so the human can
      // retry or back out, instead of being dropped back to the feed.
      setState({ pending: false, error: decideErrorMessage(error) });
      throw error;
    }
  }

  // A reconnect is a fresh handshake - any broadcast sent while disconnected
  // is gone, and there's no "changes since X" API, so this refetches
  // presence/threads wholesale. Messages are the exception: they catch up
  // via cursor when `lastMessageId` is known, falling back to a full
  // initial load otherwise.
  async function refreshAfterReconnect(): Promise<void> {
    await Promise.allSettled([loadPresence(), loadThreads(), loadIdentities()]);
    if (!state.activeThreadId) return;
    if (lastMessageId) {
      await loadMessagesAfter(state.activeThreadId, lastMessageId);
    } else {
      await loadInitialMessages(state.activeThreadId);
    }
  }

  function handleStatus(status: SocketStatus, detail?: string): void {
    // Logs independently of whatever connectSocket() also logs under
    // "socket.status" - this is the store's own view of the connection, the
    // socket layer's is the transport, and each is cheap to append.
    deps.diagnostics?.log("room.status", { status, ...(detail ? { detail } : {}) });
    // state.error is only cleared by the action that produced it succeeding,
    // never by an unrelated event - a plain reconnect used to wipe an error
    // the human hadn't read yet. "unauthorized" is the one status that
    // itself carries error content, so it's the only one that touches
    // `error` here.
    setState(status === "unauthorized" ? { status, error: detail ?? "not authorized" } : { status });
    // Not a same-instant `state.status === "disconnected"` check - the
    // status right before "connected" is always "connecting", never
    // "disconnected", so this flag instead remembers whether we dropped at
    // any point since we were last connected.
    if (status === "disconnected") {
      missedEventsSinceConnected = true;
    } else if (status === "connected" && missedEventsSinceConnected) {
      missedEventsSinceConnected = false;
      void refreshAfterReconnect();
    }
  }

  // The only function that appends to `state.messages`. The server doesn't
  // guarantee whether the message.created broadcast or reply()'s own POST
  // response lands first, so whichever wins the id check first appends; the
  // second is a no-op.
  function appendMessageIfNew(threadId: string, message: MessageRecord): void {
    if (closed || state.activeThreadId !== threadId) return;
    if (state.messages.some((existing) => existing.id === message.id)) return;
    const messages = [...state.messages, message].slice(-MAX_FEED_MESSAGES);
    lastMessageId = message.id;
    setState({ messages, scrollOffset: offsetAfterAppending(1, messages.length) });
  }

  // Someone reading history must not have the view yanked out from under them
  // by the room staying busy underneath. Following the tail (offset 0) stays
  // following; anything else shifts by however many messages arrived, which
  // holds the same message under the reader's eye.
  function offsetAfterAppending(added: number, messageCount: number): number {
    if (state.scrollOffset === 0) return 0;
    return clampOffset(state.scrollOffset + added, messageCount);
  }

  function handleEvent(event: GreenroomEvent): void {
    switch (event.type) {
      case "message.created": {
        // The thread payload on this event is a trimmed ThreadEventSummary,
        // not a full ThreadRecord - only `.id` is read here, on purpose.
        appendMessageIfNew(event.thread.id, event.message);
        return;
      }
      case "thread.changed": {
        void loadThreads();
        return;
      }
      case "thread.resolved": {
        // A thread.changed event always immediately follows this one, so a
        // second refetch here would just double the round trip.
        return;
      }
      case "presence.updated": {
        const updated = event.presence;
        const known = state.presence.some((entry) => entry.agent_handle === updated.agent_handle);
        const presence = known
          ? state.presence.map((entry) => (entry.agent_handle === updated.agent_handle ? updated : entry))
          : [...state.presence, updated];
        setState({ presence });
        // presence.updated never carries a display name, so only refresh
        // the roster for a handle we can't already resolve - a routine
        // heartbeat from a known agent shouldn't trigger an extra fetch.
        if (!state.identities.some((identity) => identity.handle === updated.agent_handle)) {
          void loadIdentities();
        }
        return;
      }
      case "identity.changed": {
        // A rename keeps the handle, so the presence branch above never fires
        // for one. This is the only signal that a display name moved.
        void loadIdentities();
        return;
      }
      case "presence.changed": {
        // Always fires right after presence.updated, whose handler has
        // already applied the merge, so refetching here too would double a
        // call that fires as often as agents heartbeat.
        return;
      }
      case "host.changed":
      case "delivery.changed": {
        // Neither host slots nor deliveries are part of RoomState yet -
        // left as explicit no-ops so future state has an obvious place to
        // wire in.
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

  const presenceTimer = setInterval(() => void loadPresence(), PRESENCE_REFRESH_INTERVAL_MS);
  // Ink owns the process lifetime; an outstanding interval would otherwise keep
  // Node alive after the UI is gone.
  presenceTimer.unref?.();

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
      // Snapshots the count `state.threads` already knows for this thread as
      // "read" - synchronous, since it needs no fetch unlike the server
      // cursor below.
      const knownCount = state.threads.find((thread) => thread.id === threadId)?.message_count ?? 0;
      setState({
        activeThreadId: threadId,
        messages: [],
        error: null,
        modal: "none",
        readCounts: { ...state.readCounts, [threadId]: knownCount },
        scrollOffset: 0,
        unresolvedMentions: [],
      });
      deps.diagnostics?.log("room.thread.opened", { threadId });
      void loadInitialMessages(threadId);
    },
    openOverlay() {
      setState({ modal: "threadPicker" });
    },
    openConfirmDecision() {
      setState({ modal: "confirmDecision" });
    },
    openNewThread() {
      pendingThreadId = null;
      setState({ modal: "newThread" });
    },
    closeModal() {
      setState({ modal: "none" });
    },
    reply,
    startThread,
    decideWithLatest,
    scrollUp(count) {
      if (!Number.isFinite(count) || count <= 0) return;
      setState({ scrollOffset: clampOffset(state.scrollOffset + count, state.messages.length) });
    },
    scrollDown(count) {
      if (!Number.isFinite(count) || count <= 0) return;
      setState({ scrollOffset: clampOffset(state.scrollOffset - count, state.messages.length) });
    },
    scrollToBottom() {
      setState({ scrollOffset: 0 });
    },
    close() {
      closed = true;
      clearInterval(presenceTimer);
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
    getThread: apiGetThread,
    listMessagesAfter: apiListMessagesAfter,
    postMessage: apiPostMessage,
    markThreadRead: apiMarkThreadRead,
    decideThread: apiDecideThread,
    createThread: apiCreateThread,
    connect: connectSocket,
    listIdentities: (options) => refreshRoster(options.apiBaseUrl, options.handle, options.token, diagnostics),
    diagnostics,
  };
}
