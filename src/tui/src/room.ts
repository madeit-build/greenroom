import {
  ApiError, connectSocket, createThread as apiCreateThread, decideThread as apiDecideThread,
  firstLine, getThread as apiGetThread,
  listMessagesAfter as apiListMessagesAfter, listPresence as apiListPresence, listThreads as apiListThreads,
  markThreadRead as apiMarkThreadRead, postMessage as apiPostMessage, refreshRoster,
  type ApiOptions, type Diagnostics, type GreenroomEvent, type MessageIntent, type MessageRecord,
  type PresenceRecord, type SocketHandle, type SocketHandlers, type SocketOptions, type SocketStatus,
  type ThreadDetail, type ThreadMessagesAfterResponse, type ThreadRecord,
} from "@greenroom/client";

// The cap this client ever keeps in `state.messages`, for a feed that has to
// stay usable at 60 columns and cheap to re-render on every event, not a
// server-enforced ceiling: GET /threads/{id} (`get_thread_detail`,
// agent_collab/store.py) returns EVERY message for a thread, unbounded, so a
// long-lived thread's initial load genuinely does hand back more than this
// and this constant is what trims it to the newest 200 client-side (see
// loadInitialMessages below). The one place a 200 IS a server-enforced
// ceiling is GET /threads/{id}/messages's own `limit` (`Query(default=200,
// ge=1, le=200)`, main.py:699), used only for the reconnect cursor catch-up
// (loadMessagesAfter) -- reusing the same number there is a coincidence of
// convenience, not a coupling either path depends on.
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

// What is currently taking over the single-column pane, in place of
// Feed+Composer -- ThreadOverlay ("threadPicker"), Task 13's own
// ConfirmDecision ("confirmDecision"), Task 14's new-thread form
// ("newThread"), or nothing ("none"). One field, not one boolean per modal:
// Task 12 shipped `overlayOpen: boolean` alone, and this task is the one the
// carry-in review flagged for it -- a second independent boolean (say,
// `confirmDecisionOpen`) would let both be true at once, which is exactly the
// "^k reopens the picker underneath the confirmation prompt" bug the review
// called out, and would leave Escape/Enter ambiguous about which modal they
// apply to. A single "what is open" field makes the two mutually exclusive by
// construction -- there is no state to represent "both", so there is nothing
// for a guard to get wrong. Task 14 confirms the prediction: a fourth member
// here, not a fourth boolean anywhere else, and every existing "is anything
// already open" guard (`modal !== "none"`) stays correct without touching a
// single one of them.
export type RoomModal = "none" | "threadPicker" | "confirmDecision" | "newThread";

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
  // True for exactly the span of one in-flight reply() OR decideWithLatest()
  // call -- the two never overlap in practice (each is only reachable from a
  // modal that replaces Feed+Composer while the other's trigger is
  // mounted), so one flag genuinely means "a write is in flight" for both,
  // the same way it already covers only reply() as of Task 11. Composer's
  // `busy` prop and ConfirmDecision's `busy` prop are both wired straight to
  // this.
  pending: boolean;
  // What ThreadOverlay/ConfirmDecision/(Task 14's new-thread form) are
  // rendered in place of -- see RoomModal's own comment above for why this
  // replaced Task 12's `overlayOpen: boolean`. RoomView's guards ("is
  // anything already open") now read `modal !== "none"` once, instead of
  // needing to grow a new `&& !state.xOpen` clause per modal.
  modal: RoomModal;
  // A client-side, session-only "have I looked at this" snapshot: threadId
  // -> the ThreadRecord.message_count seen the moment that thread was last
  // opened via openThread(). This is NOT the server's read cursor (see
  // markRead below) -- it exists only so ThreadOverlay can put an unread dot
  // on a thread, and it is honestly weaker than that dot implies: it resets
  // every process restart, and a thread this session has never opened reads
  // as unread (0) even if some other client already read it to the end
  // server-side. The server's real per-agent cursor (ThreadReadCursorRecord,
  // agent_collab/models.py) is write-only from here -- there is no GET that
  // returns it, so building a cross-session-accurate unread signal is not
  // possible with the API as it stands today. This is the honest substitute:
  // grounded entirely in data already on the wire (ThreadRecord.message_count
  // from GET /threads), never invented.
  readCounts: Record<string, number>;
}

export interface RoomDeps {
  options: { apiBaseUrl: string; handle: string; token: string };
  websocketUrl: string;
  listPresence(options: ApiOptions): Promise<PresenceRecord[]>;
  listThreads(options: ApiOptions): Promise<ThreadRecord[]>;
  // Fix round 1: the INITIAL load for a thread (openThread's own fetch, and
  // refreshAfterReconnect's when no cursor has been established yet) uses
  // this, not listMessagesAfter below -- see loadInitialMessages' own
  // comment for why. Matches the working convention already established
  // elsewhere in this codebase: the browser frontend fetches thread
  // messages via GET /threads/{id} and never calls the /messages cursor
  // endpoint at all (src/frontend/src/lib/api/queries.ts:40).
  getThread(options: ApiOptions, threadId: string): Promise<ThreadDetail>;
  // Cursor catch-up ONLY -- every call site now always passes a non-null
  // `after` (loadMessagesAfter below). GET /threads/{id}/messages's own
  // `ORDER BY created_at ASC LIMIT 200` (store.py:1517, no cursor) is
  // exactly backwards for an initial load (the OLDEST 200 of a
  // >200-message thread, not the newest) -- correct ordering for what a
  // cursor query is actually for: "everything since the last id I saw",
  // walking forward in time from a known point, where ascending is right.
  listMessagesAfter(
    options: ApiOptions, threadId: string, after: string
  ): Promise<ThreadMessagesAfterResponse>;
  connect(options: SocketOptions, handlers: SocketHandlers): SocketHandle;
  // Not optional, unlike listIdentities below: reply() is core to this task
  // ("the human can finally talk"), not a nice-to-have that degrades to a
  // raw handle. Every room.test.ts fixture from here on supplies one.
  postMessage(
    options: ApiOptions, threadId: string, body: { details: string; intent: MessageIntent }
  ): Promise<MessageRecord>;
  // Required, like postMessage above: recording the read cursor is this
  // task's own job, not an extra. It still never gates the open -- see
  // markRead's own comment below for why a required dependency and a
  // non-blocking failure are not a contradiction.
  markThreadRead(options: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void>;
  // Required, matching postMessage/markThreadRead above: naming the message
  // that decides a thread is this task's own job. POST
  // /threads/{id}/decision, never /resolve -- see decideWithLatest's own
  // comment for why (the latter is `deprecated=True`, main.py:788, and
  // rejects mutating a thread that already has a decision_message_id).
  decideThread(options: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord>;
  // Required, same as the three above: starting a thread is this task's own
  // job, not an extra. `summary` is required server-side
  // (ThreadCreateRequest.summary, min_length=1, agent_collab/models.py) --
  // startThread below derives it from the body with `firstLine`, the same
  // rule the server itself uses for message headlines, rather than inventing
  // a second truncation rule (see startThread's own comment for the proof
  // that Composer's validation keeps this call from ever sending an empty
  // string).
  createThread(options: ApiOptions, body: { topic: string; summary: string }): Promise<ThreadRecord>;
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
  // Sets `state.modal`, which openThread also writes to (picking a thread
  // dismisses whatever modal was open) -- see RoomModal's own comment for
  // why this lives on the store rather than as component state in whatever
  // renders ThreadOverlay/ConfirmDecision.
  openOverlay(): void;
  // Task 13's own modal trigger, same shape as openOverlay above. Does NOT
  // take the message to quote -- RoomView reads `state.messages.at(-1)`
  // fresh on every render instead (see decideWithLatest's own comment for
  // why a snapshot taken at open time would be the wrong choice here).
  openConfirmDecision(): void;
  // Task 14's own modal trigger, same shape as openOverlay/openConfirmDecision
  // above. Also resets whatever `startThread` may privately remember about a
  // previous, abandoned attempt (see startThread's own comment on why that
  // memory exists and why it must not survive a fresh open) -- so pressing
  // ^n again after walking away from a failed attempt always starts clean,
  // rather than silently resuming a thread the human never asked to return
  // to.
  openNewThread(): void;
  // Generalizes Task 12's closeOverlay: closes whichever modal is currently
  // open, not "the overlay" specifically. ThreadOverlay's onDismiss and
  // ConfirmDecision's onCancel both wire to this same method -- there is one
  // way to close a modal in this app, not one per modal.
  closeModal(): void;
  // Posts to the active thread and never sends `summary` -- the server
  // derives the delivery headline itself (derive_delivery_summary,
  // src/agent_collab/summaries.py) precisely so it is never authored twice.
  // Per the write-throws convention (Task 3), a failed reply rejects after
  // updating `state.error`/`state.pending` itself, so a caller that only
  // cares about rendering the resulting state doesn't have to also catch.
  reply(details: string, intent: MessageIntent): Promise<void>;
  // The payoff of Task 10's arity bet: creates a thread (POST /threads) then
  // posts its first message (POST /threads/{id}/messages) -- two independent
  // calls, no transaction around them -- and opens the result either way. See
  // startThread's own comment in createRoom for exactly what "either way"
  // means for each of the two ways this can fail differently. Same
  // writes-throw convention as reply()/decideWithLatest: a rejected promise
  // means `state.error`/`state.pending` are already updated before the
  // rethrow.
  startThread(topic: string, details: string, intent: MessageIntent): Promise<void>;
  // Names `state.messages.at(-1)` as the thread's decision. Same
  // writes-throw convention as reply() -- see its own comment for what
  // "the newest message this client knows" is and is not honest to claim.
  decideWithLatest(): Promise<void>;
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
  };
}

// A 409 on POST /threads/{id}/messages carries an OBJECT detail (`{message,
// decision_message_id}`, main.py:716-722), not a string -- ApiError
// (greenroom-client/src/api.ts) preserves whatever shape the server sent
// verbatim in `.detail`, so this is the one place that has to know both
// possible shapes. A 422 (the @all/@here handoff refusal, main.py:730-736)
// carries a plain string, used as-is so the human sees the server's exact
// wording. Any other ApiError falls back to its own message
// ("Greenroom API responded {status}") rather than risking `[object
// Object]`; a non-ApiError (a network throw, a DNS failure, fetch itself
// rejecting) falls back to the same `errorMessage` helper every other
// failure path in this file already uses.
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

// A 409 (already decided, ThreadAlreadyDecidedError -> HTTPException(409,
// str(error)), main.py:822-823) and a 422 (message_id not on this thread,
// InvalidThreadReferenceError -> HTTPException(422, str(error)),
// main.py:824-825) both carry a plain STRING detail -- unlike reply()'s 409
// above, decide_thread never builds an object detail, so this is simpler
// than replyErrorMessage rather than a copy of it.
function decideErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.detail;
    if (typeof detail === "string") return detail;
    return error.message;
  }
  return errorMessage(error);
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
  // Private to startThread's own retry story -- NOT part of RoomState,
  // because nothing outside this closure needs to read it (mirrors
  // lastMessageId/missedEventsSinceConnected above, the same "implementation
  // detail of the store" class of variable). Set the instant createThread
  // succeeds; cleared the instant postMessage finally succeeds too, OR the
  // instant openNewThread() is called again (a fresh ^n abandons whatever
  // this remembered, on purpose -- see openNewThread's own comment). While
  // set, a subsequent startThread() call skips createThread entirely and
  // retries only the postMessage half against this same id -- the "one
  // keystroke" retry the brief asks for, and the reason a retry can never
  // double-create a thread no matter how many times ^s is pressed.
  let pendingThreadId: string | null = null;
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

  // The one deliberate exception to this file's "writes throw" convention
  // (Task 3): POST /threads/{id}/read is bookkeeping, not a gate. A human
  // must be able to read a thread whether or not the server manages to
  // record that they did -- so unlike reply()/postMessage, a failure here is
  // logged (every failure still reaches the diagnostics log, per the plan's
  // own global rule) and then dropped on the floor, never surfaced as
  // state.error and never rethrown to whatever called openThread.
  async function markRead(threadId: string, lastReadMessageId: string | null): Promise<void> {
    try {
      await deps.markThreadRead(apiOptions, threadId, lastReadMessageId);
    } catch (error) {
      deps.diagnostics?.log("room.thread.read_failed", { threadId, message: errorMessage(error) });
    }
  }

  // Fix round 1: the INITIAL fetch for a thread -- kicked off by
  // openThread() the instant it clears `state.messages` to `[]`, and by
  // refreshAfterReconnect() when no message has ever been seen yet
  // (`lastMessageId` still null). Uses GET /threads/{id}
  // (`get_thread_detail`, agent_collab/store.py), which returns EVERY
  // message for the thread, unbounded, in ascending `created_at` order --
  // not GET /threads/{id}/messages with no cursor, whose own query is
  // `ORDER BY created_at ASC LIMIT 200` (store.py:1517): for a thread with
  // MORE than 200 messages, that endpoint's first page is the OLDEST 200,
  // not the newest, and every downstream consumer of `state.messages` (the
  // feed itself, the read cursor markRead sends, decideWithLatest's own
  // message id) would silently be working from the wrong end of the
  // conversation. Slicing the LAST `MAX_FEED_MESSAGES` of an ascending,
  // unbounded list is what actually keeps the newest -- the same trick
  // `windowed = merged.slice(-MAX_FEED_MESSAGES)` already does below, now
  // applied to a response that can genuinely be longer than the window
  // instead of one the server had already capped to it. The tradeoff this
  // accepts: a very long-lived thread's initial open now transfers its full
  // history over the wire before trimming client-side, rather than the
  // server capping the payload itself -- accepted because it matches the
  // working convention already established elsewhere in this codebase (see
  // RoomDeps.getThread's own comment), not invented for this fix.
  async function loadInitialMessages(threadId: string): Promise<void> {
    try {
      const detail = await deps.getThread(apiOptions, threadId);
      // The active thread may have changed (or the room may have closed)
      // while this was in flight; a stale response must never land on top
      // of whatever the user has since switched to.
      if (closed || state.activeThreadId !== threadId) return;
      // Same Task 11 guarantee as before, unchanged by which endpoint this
      // fetch used to get here: Composer renders (and can post) the moment
      // activeThreadId is set, before this fetch resolves, so a reply's own
      // POST response or a live broadcast for this thread can land via
      // appendMessageIfNew() while this request is still in flight. Read
      // `state.messages` now (after the await, not the `[]` it was when
      // this call started) and keep whatever is present that the fetch
      // itself doesn't already know about, appended after the fetched page
      // since anything appended locally during this window necessarily
      // happened after the server's snapshot. A wholesale `detail.messages`
      // replace here would silently erase exactly the message reply() just
      // optimistically added.
      const merged = [...detail.messages, ...state.messages.filter(
        (existing) => !detail.messages.some((fetched) => fetched.id === existing.id)
      )];
      const windowed = merged.slice(-MAX_FEED_MESSAGES);
      lastMessageId = windowed.at(-1)?.id ?? lastMessageId;
      setState({ messages: windowed, error: null });
      // Marking read is about "the human just opened this thread," which
      // happens exactly once per openThread() call. The newest id known at
      // this point (or null, for an empty thread) is exactly what the
      // brief asks markThreadRead to be called with -- and is now genuinely
      // the thread's true newest message, not whatever a 200-message ASC
      // page happened to end on.
      void markRead(threadId, windowed.at(-1)?.id ?? null);
    } catch (error) {
      if (closed || state.activeThreadId !== threadId) return;
      deps.diagnostics?.log("room.messages.load_failed", { threadId, message: errorMessage(error) });
      setState({ error: `could not load messages for this thread` });
    }
  }

  // Cursor catch-up ONLY, used by refreshAfterReconnect once `lastMessageId`
  // is known -- ascending-from-a-known-point is exactly what GET
  // /threads/{id}/messages's own cursor semantics are for, unlike the
  // no-cursor case loadInitialMessages now owns instead (see its own
  // comment, and RoomDeps.listMessagesAfter's).
  async function loadMessagesAfter(threadId: string, after: string): Promise<void> {
    try {
      const response = await deps.listMessagesAfter(apiOptions, threadId, after);
      if (closed || state.activeThreadId !== threadId) return;
      const merged = [...state.messages, ...response.messages.filter(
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

  // Posts to whichever thread is active when the call is made. No
  // `summary` in the body, ever: the server derives the delivery headline
  // itself from `details` (derive_delivery_summary, summaries.py) and its
  // own module comment explains why -- a client-authored summary written
  // back would render as a caption above the identical first line of
  // `details` (see Feed.tsx's `bodyFor`), the exact redundancy that
  // function exists to remove. `pending` is set for the span of the
  // request only; on failure `state.error`/`state.pending` are updated
  // before the rejection is rethrown (writes throw -- Task 3's
  // convention), so a caller that only renders RoomState doesn't have to
  // also catch, but one that wants to (e.g. a future retry) still can.
  //
  // The "no active thread" guard lives INSIDE the try, not before it: every
  // failure this function can produce, including that one, must reach
  // `room.reply.failed` and `state.error` the same way. The live UI cannot
  // hit this path today (Composer only renders once a thread is open), but
  // `reply` is a public method on `Room` and Tasks 12-14 all add new
  // callers -- a guard that silently skips the log is exactly the kind of
  // thing that stops being unreachable without anyone noticing.
  async function reply(details: string, intent: MessageIntent): Promise<void> {
    const threadId = state.activeThreadId;
    try {
      if (!threadId) {
        throw new Error("no active thread to reply in");
      }
      setState({ pending: true });
      const message = await deps.postMessage(apiOptions, threadId, { details, intent });
      // Order-independent: if the message.created broadcast for this same
      // message already landed while this POST was in flight,
      // appendMessageIfNew's id check makes this a no-op rather than a
      // second row.
      appendMessageIfNew(threadId, message);
      // The active thread can change while this POST is in flight (nothing
      // does that yet, but reply() is a public method Tasks 12-14 all add
      // callers to -- same staleness class loadMessages/appendMessageIfNew
      // already guard against). `error: null` only belongs to whichever
      // thread is now displayed, so it is skipped on a stale settle; but
      // `pending` is not thread-scoped -- it means "the request this call
      // made hasn't settled yet" -- so it is always cleared. Guarding it
      // too would leave a *different* thread's composer stuck showing busy
      // forever once the stale request finally resolves.
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      setState({ pending: false, error: null });
    } catch (error) {
      // Never the message body, never the token -- only enough to diagnose
      // *that* a reply failed and against which thread/status (null when
      // there was no active thread to begin with), matching the no-body
      // convention api.ts's own `api.error` log already follows. Logged and
      // rethrown unconditionally, regardless of the staleness check below:
      // "a reply failed" is a fact about this specific request, not about
      // whichever thread happens to be on screen when it settles, and the
      // caller that made this exact call still needs to see its own
      // rejection either way (writes throw -- Task 3's convention).
      deps.diagnostics?.log("room.reply.failed", {
        threadId, status: error instanceof ApiError ? error.status : undefined,
      });
      // Same staleness class as the success branch above, but not a mirror
      // of it -- clearing an error and setting one are different
      // operations. The success branch skips writing `error: null` on a
      // stale settle so it can't erase a *newer* error the now-active
      // thread has already earned. Here, writing a *new* `error` string on
      // a stale settle would be worse: it would silently overwrite
      // whatever the now-active thread's own state.error already says
      // (nothing, or a real problem of its own) with a failure message
      // about a thread nobody is looking at anymore. So this failure's
      // message is only written when it still belongs to the active
      // thread; `pending` is cleared either way, for the same reason as
      // the success branch (it tracks this request's own lifecycle, not
      // which thread is displayed).
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        throw error;
      }
      setState({ pending: false, error: replyErrorMessage(error) });
      throw error;
    }
  }

  // The payoff of Task 10's arity bet, and the two-call problem the brief
  // names directly: POST /threads then POST /threads/{id}/messages, with no
  // transaction around them. `topic` and `details` are exactly what the
  // two-field Composer's own `values.topic`/`values.details` hold; `summary`
  // is never typed separately -- it is `firstLine(details)`, the same rule
  // derive_delivery_summary/first_line (agent_collab/summaries.py) already
  // use for message headlines, so a headline is never authored twice by two
  // different rules. This is provably never empty when Composer is the only
  // caller: Composer's own `allFieldsFilled` blocks ^s unless
  // `details.trim().length > 0`, and `firstLine` finds the first line that
  // survives a per-line trim -- if the whole string's trim is non-empty, some
  // character survives, that character lives on exactly one line, and
  // trimming that one line cannot remove it. So `firstLine(details)` is
  // non-empty whenever `details.trim()` is, which is exactly what
  // ThreadCreateRequest.summary's `min_length=1` (models.py) requires: a 422
  // from THIS specific cause is unreachable through the composer, unlike
  // MessageCreateRequest.summary above, which the server treats as optional.
  //
  // What happens on failure is the substance of this function, and the two
  // failure points have different correct outcomes:
  //
  // - createThread fails: nothing was created, nothing is opened, both typed
  //   fields survive (Composer is never remounted -- App.tsx wires this
  //   modal's onCancel/onSubmit the same "same instance either way" way
  //   reply()'s own composer already works), and `state.error` shows next to
  //   them.
  // - createThread succeeds but postMessage fails: unlike reply()'s "no
  //   active thread" guard, this is not a hypothetical -- a POST that fails
  //   AFTER a 2xx for the first call is the exact scenario the brief calls
  //   out by name. The thread is real now; leaving it invisible until a
  //   second, successful POST would strand it (a caller has to dig it up via
  //   ^k to ever see it, or worse, forget it exists). So it is opened
  //   immediately, right here, the moment createThread resolves --
  //   `activeThreadId`/`messages`/`threads` all update before postMessage is
  //   even attempted, not after it settles. `pendingThreadId` remembers its
  //   id so a retry (the human hits ^s again on the same still-open form)
  //   skips createThread and only retries postMessage -- "one keystroke,"
  //   and no risk of a second thread for the same topic no matter how many
  //   times that retry fails.
  //
  // `state.modal` is deliberately NOT set to "none" until postMessage
  // actually succeeds -- App.tsx's new-thread Composer stays mounted, same
  // instance, through a postMessage failure, which is what "keep the body in
  // the composer" cashes out to: there is no second Composer instance to
  // thread a value into, because the first one never left.
  async function startThread(topic: string, details: string, intent: MessageIntent): Promise<void> {
    setState({ pending: true });
    let threadId = pendingThreadId;
    if (!threadId) {
      try {
        const created = await deps.createThread(apiOptions, { topic, summary: firstLine(details) });
        threadId = created.id;
        pendingThreadId = threadId;
        // Same "a reconnect cursor from the PREVIOUS thread must never leak
        // into this one" reasoning as openThread()'s own `lastMessageId =
        // null` -- this bypasses openThread() entirely (it does not fit: a
        // freshly created thread's message count is known locally, not worth
        // a GET /threads/{id} round trip to rediscover what this call already
        // knows), so it has to repeat that one line rather than inherit it.
        lastMessageId = null;
        setState({
          threads: [created, ...state.threads],
          activeThreadId: threadId,
          messages: [],
          error: null,
        });
        deps.diagnostics?.log("room.thread.opened", { threadId });
      } catch (error) {
        // Reuses replyErrorMessage rather than a third parser: create_thread's
        // own explicit failure (InvalidThreadReferenceError -> 400,
        // main.py:654-655) carries a plain string detail, handled identically
        // to reply()'s 422 case. A Pydantic validation 422 (list-shaped
        // detail, matching neither of replyErrorMessage's specific shapes) is
        // the one case that would only get its generic fallback rather than a
        // real message -- but fix round 1 closed the only input this
        // composer can produce that would trigger one: `topic`'s `maxLength`
        // (App.tsx's NEW_THREAD_FIELDS) is ThreadCreateRequest.topic's own
        // 200-char cap, so a too-long topic is now untypeable rather than
        // merely unreported, and `summary` (firstLine(details), capped at
        // 120) never approaches its own 500-char cap either. What's left
        // reachable from createThread through this form is a 400 (plain
        // string, already handled) or a network/5xx failure (already falls
        // through replyErrorMessage's generic branch correctly, same as
        // reply()'s own network-throw case) -- no remaining gap a dedicated
        // parser would close.
        deps.diagnostics?.log("room.startThread.create_failed", {
          status: error instanceof ApiError ? error.status : undefined,
        });
        setState({ pending: false, error: replyErrorMessage(error) });
        throw error;
      }
    }
    try {
      const message = await deps.postMessage(apiOptions, threadId, { details, intent });
      // Fully done: the next startThread() call (a genuinely new topic, from
      // a freshly reopened modal) must createThread again, not resume this
      // one.
      pendingThreadId = null;
      appendMessageIfNew(threadId, message);
      // Same staleness class as reply()'s own success branch -- see its
      // comment for why `error: null` is skipped (never erase a *newer*
      // thread's own error) while `pending` is always cleared (it tracks this
      // call's lifecycle, not which thread is on screen).
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      // Requirement 5's read-cursor answer: the human who just authored this
      // thread's first message has, by construction, already read up to it --
      // there is no server GET for the read cursor to check this against (see
      // RoomState.readCounts' own comment), so 1 is not a guess, it is the
      // true count of a thread this call itself just created and posted into.
      // markThreadRead below records the same fact server-side, the same way
      // openThread()'s own initial load does for a thread opened by picking
      // it rather than creating it.
      setState({ pending: false, error: null, modal: "none", readCounts: { ...state.readCounts, [threadId]: 1 } });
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

  // Names `state.messages.at(-1)` -- the newest message THIS CLIENT'S OWN
  // LIVE VIEW has for the active thread -- as the thread's decision (POST
  // /threads/{id}/decision, never the deprecated /resolve: main.py:788 locks
  // that route from ever mutating a thread that already has a
  // decision_message_id, and /decision is the only route that takes one at
  // all, DecideThreadRequest, models.py:119-120).
  //
  // Fix round 1: as of loadInitialMessages using GET /threads/{id} (see its
  // own comment), that id is now genuinely the thread's true newest message
  // in every reachable case, not just for a thread with 200 or fewer
  // messages total. `get_thread_detail` returns every message for the
  // thread, unbounded, ascending -- so `.slice(-MAX_FEED_MESSAGES)` on the
  // initial load keeps the newest MAX_FEED_MESSAGES regardless of how long
  // the thread's full history is, the same way live message.created
  // broadcasts (appendMessageIfNew) and the reconnect cursor catch-up
  // (loadMessagesAfter) already only ever drop from the OLD end. Before
  // this fix, the initial load went through GET /threads/{id}/messages with
  // no cursor instead, whose own query is `ORDER BY created_at ASC LIMIT
  // 200` (store.py:1517) -- for a thread with more than 200 messages,
  // opened fresh, that returned the OLDEST 200, and this function (along
  // with the read cursor markRead sends and the feed itself) was silently
  // working from the wrong end of the conversation. See room.test.ts's "a
  // thread with more than 200 messages opens showing the newest" for the
  // regression test that would have caught it.
  async function decideWithLatest(): Promise<void> {
    const threadId = state.activeThreadId;
    const messageId = state.messages.at(-1)?.id ?? null;
    try {
      // Neither guard is reachable through the live UI today --
      // ConfirmDecision.tsx never wires 'y' to onConfirm when there is no
      // message to quote (its own module comment), and RoomView only opens
      // this modal when there is an active thread. Same "guard lives inside
      // the try, log unconditionally" reasoning as reply()'s own "no active
      // thread" guard above: `decideWithLatest` is a public Room method,
      // and a guard that silently skipped the log here would stop being
      // unreachable the moment some future caller (a test, Task 14) reached
      // it directly.
      if (!threadId) {
        throw new Error("no active thread to decide");
      }
      if (!messageId) {
        throw new Error("nothing to decide with");
      }
      setState({ pending: true });
      const thread = await deps.decideThread(apiOptions, threadId, messageId);
      // Same staleness class as reply()'s success branch: the active thread
      // can change while this POST is in flight. `pending` always clears
      // (it tracks this request's own lifecycle); the thread-list merge,
      // `error: null`, and closing the modal are all skipped on a stale
      // settle, for the same reason reply() skips `error: null` there --
      // none of the three belong to whatever thread/modal is on screen now.
      if (closed || state.activeThreadId !== threadId) {
        setState({ pending: false });
        return;
      }
      // Optimistic merge, same shape as appendMessageIfNew: updates
      // state.threads immediately with the server's own returned
      // ThreadRecord (now carrying decision_message_id/decided_by/status)
      // rather than waiting on the thread.changed broadcast this endpoint
      // also fires (broadcast_thread_resolved, main.py:828) to round-trip
      // back through loadThreads(). RoomView reads `decision_message_id`
      // off `state.threads` to decide whether Composer or the decided
      // banner renders, so this is what makes that switch instant instead
      // of lagging one socket round trip behind.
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
      // `modal` is deliberately left alone here (unlike the success branch,
      // which always closes it) -- requirement 5's "must not lose the
      // human's place": a failing decide leaves ConfirmDecision mounted, now
      // showing this same error next to the prompt it failed against, so
      // the human can retry or back out with 'n'/Escape rather than being
      // dropped back to the feed with no explanation.
      setState({ pending: false, error: decideErrorMessage(error) });
      throw error;
    }
  }

  // A reconnect is a fresh handshake, not a resumed session -- any
  // thread.changed/presence.changed/host.changed/delivery.changed broadcast
  // sent while disconnected is simply gone, and there is no "changes since
  // X" API for threads or presence to recover it with. So on reconnect this
  // refetches both wholesale. Messages are the one exception: GET
  // /threads/{id}/messages takes a cursor (`after`), so the active thread's
  // feed catches up precisely instead of re-fetching everything, using the
  // id of the last message this store actually saw as the cursor -- unless
  // there isn't one yet (`lastMessageId` still null, e.g. a drop this quick
  // right after openThread(), before its own initial fetch ever resolved),
  // in which case there is nothing to catch up FROM and this falls back to
  // the same initial-load path openThread() itself uses.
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
    // Required by the brief's Interfaces block: every status change reaches
    // the log, independent of whatever the underlying connectSocket() also
    // logs under "socket.status" when it is handed its own `diagnostics`.
    // The two are intentionally not deduplicated -- this event is scoped to
    // the room store's own view of the connection, the socket layer's is
    // scoped to the transport, and each is cheap to append.
    deps.diagnostics?.log("room.status", { status, ...(detail ? { detail } : {}) });
    // Same asymmetric-staleness discipline as reply()/decideWithLatest()
    // (Tasks 11/13): state.error is only ever cleared as a side effect of
    // the specific action that produced it succeeding (a reply that lands, a
    // decide that lands, a thread that loads) -- never as a side effect of
    // an unrelated event. Clearing it unconditionally on every status change
    // used to mean a plain reconnect (disconnected -> connecting ->
    // connected), which carries no information about whether whatever
    // produced the current error is now fixed, silently wiped an error the
    // human has not yet read. "unauthorized" is the one status this store
    // treats as itself carrying error content, so it is the only one that
    // touches `error` here; every other status leaves it exactly as it was.
    setState(status === "unauthorized" ? { status, error: detail ?? "not authorized" } : { status });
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

  // The one function that ever appends to `state.messages`, shared by two
  // callers that can both see the exact same message: the `message.created`
  // broadcast every subscriber (including the sender's own socket) receives,
  // and reply()'s own POST response. The server does not guarantee which
  // arrives first -- confirmed nothing in main.py's add_message orders the
  // broadcast relative to the HTTP response, and a slow render loop or a
  // fast local socket can plausibly deliver the broadcast before this
  // process's own `await fetch(...)` resolves. Whichever call lands first
  // wins the append; the id check makes the second one a no-op instead of a
  // duplicate row in the feed.
  function appendMessageIfNew(threadId: string, message: MessageRecord): void {
    if (closed || state.activeThreadId !== threadId) return;
    if (state.messages.some((existing) => existing.id === message.id)) return;
    const messages = [...state.messages, message].slice(-MAX_FEED_MESSAGES);
    lastMessageId = message.id;
    setState({ messages });
  }

  function handleEvent(event: GreenroomEvent): void {
    switch (event.type) {
      case "message.created": {
        // The thread payload on this event is the six-field
        // ThreadEventSummary the server hand-builds (main.py:148-162), not a
        // full ThreadRecord -- only `.id` is read here, on purpose.
        appendMessageIfNew(event.thread.id, event.message);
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
      // Snapshot the count `state.threads` already knows for this thread
      // (from the last GET /threads or thread.changed refetch) as "read" --
      // synchronous, unlike the server cursor above, because it only needs a
      // count already sitting in state, not a message id that requires a
      // fetch. See RoomState.readCounts's own comment for what this is (and
      // is not) honest to claim.
      const knownCount = state.threads.find((thread) => thread.id === threadId)?.message_count ?? 0;
      setState({
        activeThreadId: threadId,
        messages: [],
        error: null,
        modal: "none",
        readCounts: { ...state.readCounts, [threadId]: knownCount },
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
      // See pendingThreadId's own comment: a fresh ^n always starts clean,
      // even if the last attempt through this modal ended in an abandoned,
      // still-open (but unposted-to) thread.
      pendingThreadId = null;
      setState({ modal: "newThread" });
    },
    closeModal() {
      setState({ modal: "none" });
    },
    reply,
    startThread,
    decideWithLatest,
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
