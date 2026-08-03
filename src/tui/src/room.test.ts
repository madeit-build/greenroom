import { ApiError } from "@greenroom/client";
import { expect, test, vi } from "vitest";
import { createRoom, PRESENCE_REFRESH_INTERVAL_MS } from "./room.js";

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "m-99", thread_id: "t-1", author: "h-me", author_avatar: null, summary: null,
    details: "hi", action_requested: null, artifacts: [], intent: "fyi", created_at: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

function deps(overrides = {}) {
  return {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [{ agent_handle: "h-wren", client_type: "agent" }],
    listThreads: async () => [{ id: "t-1", topic: "port conflict" }],
    getThread: async () => ({ thread: thread(), messages: [] }),
    listMessagesAfter: async () => ({ thread_id: "t-1", after: null, messages: [] }),
    postMessage: async () => message(),
    markThreadRead: async () => {},
    decideThread: async () => thread(),
    connect: () => ({ close: () => {} }),
    ...overrides,
  } as never;
}

function thread(overrides: Record<string, unknown> = {}) {
  return {
    id: "t-1", topic: "port conflict", summary: "", created_by: "h-me", repo: null, branch: null,
    tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
    last_message_author: null, last_message_author_handle: null, message_count: 0,
    has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
    parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
    decision_message_id: null, decided_by: null,
    ...overrides,
  };
}

async function openedRoom(overrides: Record<string, unknown> = {}) {
  const room = createRoom(deps(overrides));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-1"));
  return room;
}

test("starts empty and connecting", () => {
  const room = createRoom(deps());
  expect(room.getState().status).toBe("connecting");
  expect(room.getState().threads).toEqual([]);
  room.close();
});

test("loads presence and threads, notifying subscribers", async () => {
  const room = createRoom(deps());
  const seen: unknown[] = [];
  room.subscribe((state) => seen.push(state));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  expect(room.getState().presence).toHaveLength(1);
  expect(seen.length).toBeGreaterThan(0);
  room.close();
});

test("appends a message.created for the active thread without refetching", async () => {
  const getThread = vi.fn(async () => ({ thread: thread(), messages: [] }));
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    getThread,
    connect: (_o: unknown, handlers: { onEvent: (e: unknown) => void }) => {
      emit = handlers.onEvent;
      return { close: () => {} };
    },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(getThread).toHaveBeenCalled());
  const before = getThread.mock.calls.length;
  emit({ type: "message.created", thread: { id: "t-1" }, message: { id: "m-9", details: "hi" } });
  expect(room.getState().messages.at(-1)).toMatchObject({ id: "m-9" });
  expect(getThread.mock.calls.length).toBe(before);
  room.close();
});

test("ignores message.created for a thread that is not open", async () => {
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  emit({ type: "message.created", thread: { id: "t-OTHER" }, message: { id: "m-9" } });
  expect(room.getState().messages).toHaveLength(0);
  room.close();
});

test("windows the feed to 200 messages", async () => {
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  for (let i = 0; i < 250; i += 1) {
    emit({ type: "message.created", thread: { id: "t-1" }, message: { id: `m-${i}` } });
  }
  expect(room.getState().messages).toHaveLength(200);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-50" });
  room.close();
});

test("refetches threads on thread.changed", async () => {
  const listThreads = vi.fn(async () => [{ id: "t-1", topic: "port conflict" }]);
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    listThreads,
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(1));
  emit({ type: "thread.changed" });
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
  room.close();
});

// The presence path deliberately only refetches the roster for a handle it
// cannot already resolve, and a rename keeps the handle. So a renamed agent who
// is already known never triggers that branch, and this event is the only thing
// that tells an open session a display name moved.
test("refetches identities on identity.changed", async () => {
  const listIdentities = vi.fn(async () => [{ handle: "h-wren", display_name: "wren", avatar: null }]);
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    listIdentities,
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(listIdentities).toHaveBeenCalledTimes(1));
  emit({ type: "identity.changed" });
  await vi.waitFor(() => expect(listIdentities).toHaveBeenCalledTimes(2));
  room.close();
});

// The server decides online/offline at read time from a TTL it never exposes,
// and presence.updated only ever fires on a heartbeat, which by definition
// means online. An agent that simply stops heartbeating emits nothing at all,
// so without a refetch its cached record reads as present for the life of the
// session.
test("refetches presence on a timer so a departed agent stops reading as present", async () => {
  vi.useFakeTimers();
  try {
    let heartbeating = true;
    const listPresence = vi.fn(async () => [{
      agent_handle: "h-wren", client_type: "agent", status: heartbeating ? "online" : "offline",
      avatar: null, current_repo: null, current_branch: null, last_seen_at: "now",
    }]);
    const room = createRoom(deps({ listPresence }));

    await vi.advanceTimersByTimeAsync(0);
    expect(room.getState().presence[0]?.status).toBe("online");

    heartbeating = false;
    await vi.advanceTimersByTimeAsync(PRESENCE_REFRESH_INTERVAL_MS);

    expect(listPresence).toHaveBeenCalledTimes(2);
    expect(room.getState().presence[0]?.status).toBe("offline");
    room.close();
  } finally {
    vi.useRealTimers();
  }
});

test("stops polling presence once the room is closed", async () => {
  vi.useFakeTimers();
  try {
    const listPresence = vi.fn(async () => [{ agent_handle: "h-wren", client_type: "agent" }]);
    const room = createRoom(deps({ listPresence }));
    await vi.advanceTimersByTimeAsync(0);
    room.close();
    await vi.advanceTimersByTimeAsync(PRESENCE_REFRESH_INTERVAL_MS * 3);
    expect(listPresence).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("surfaces unauthorized as a terminal state", async () => {
  let status: (s: string, d?: string) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onStatus: (s: string, d?: string) => void }) => {
      status = h.onStatus; return { close: () => {} };
    },
  }));
  status("unauthorized", "handshake refused with 403");
  expect(room.getState().status).toBe("unauthorized");
  room.close();
});

test("a reconnect cycle does not clear a human-facing error the store already set", async () => {
  let status: (s: string, d?: string) => void = () => {};
  const postMessage = vi.fn(async () => {
    throw new ApiError(422, "A handoff cannot be sent to @all or @here. Name one agent.");
  });
  const room = createRoom(deps({
    postMessage,
    connect: (_o: unknown, h: { onStatus: (s: string, d?: string) => void }) => {
      status = h.onStatus; return { close: () => {} };
    },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-1"));

  await expect(room.reply("@all go", "handoff")).rejects.toThrow();
  expect(room.getState().error).toBe("A handoff cannot be sent to @all or @here. Name one agent.");

  status("connected");
  status("disconnected");
  status("connecting");
  status("connected");

  expect(room.getState().error).toBe("A handoff cannot be sent to @all or @here. Name one agent.");
  room.close();
});

// Drives the exact disconnected -> connecting -> connected sequence
// connectSocket's own retry loop produces, not a two-step shortcut: a
// two-step version would pass even against a comparison that never sees
// "disconnected" at the "connected" instant.
// Also pins the roster refetch: a rename that lands while the socket is down
// broadcasts identity.changed to nobody, so reconnect is the only thing that
// repairs a name missed during the gap.
test("reconnecting after a drop refetches presence, threads and the roster, and catches up messages via the cursor", async () => {
  const listPresence = vi.fn(async () => [{ agent_handle: "h-wren", client_type: "agent" }]);
  const listIdentities = vi.fn(async () => [{ handle: "h-wren", display_name: "wren", avatar: null }]);
  const listThreads = vi.fn(async () => [{ id: "t-1", topic: "port conflict" }]);
  const getThread = vi.fn(async () => ({ thread: thread(), messages: [message({ id: "m-1" })] }));
  const listMessagesAfter = vi.fn(
    async (_options: unknown, _threadId: string, after: string) => (
      { thread_id: "t-1", after, messages: [message({ id: "m-2" })] }
    )
  );
  let status: (s: string, d?: string) => void = () => {};
  const room = createRoom(deps({
    listPresence,
    listIdentities,
    listThreads,
    getThread,
    listMessagesAfter,
    connect: (_o: unknown, h: { onStatus: (s: string, d?: string) => void }) => {
      status = h.onStatus;
      return { close: () => {} };
    },
  }));

  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));
  expect(listPresence).toHaveBeenCalledTimes(1);
  expect(listThreads).toHaveBeenCalledTimes(1);
  expect(getThread).toHaveBeenCalledTimes(1);
  expect(listMessagesAfter).not.toHaveBeenCalled();

  status("connected");
  status("disconnected");
  status("connecting");
  status("connected");

  await vi.waitFor(() => expect(listPresence).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(listIdentities).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(listMessagesAfter).toHaveBeenCalledTimes(1));
  expect(getThread).toHaveBeenCalledTimes(1);
  expect(listMessagesAfter.mock.calls[0]?.[2]).toBe("m-1");
  expect(room.getState().messages.map((message) => message.id)).toEqual(["m-1", "m-2"]);
  room.close();
});

test("reconnecting when the active thread has no messages yet falls back to the initial getThread load", async () => {
  const getThread = vi.fn(async () => ({ thread: thread(), messages: [] }));
  const listMessagesAfter = vi.fn(async () => ({ thread_id: "t-1", after: "x", messages: [] }));
  let status: (s: string, d?: string) => void = () => {};
  const room = createRoom(deps({
    getThread,
    listMessagesAfter,
    connect: (_o: unknown, h: { onStatus: (s: string, d?: string) => void }) => {
      status = h.onStatus;
      return { close: () => {} };
    },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(getThread).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(room.getState().messages).toEqual([]));

  status("connected");
  status("disconnected");
  status("connecting");
  status("connected");

  await vi.waitFor(() => expect(getThread).toHaveBeenCalledTimes(2));
  expect(listMessagesAfter).not.toHaveBeenCalled();
  room.close();
});

// GET /threads/{id} returns every message, ascending, with no server-side
// limit; the client's own `.slice(-MAX_FEED_MESSAGES)` in loadInitialMessages
// is what keeps the newest 200 regardless of thread length. Checked against
// the feed, the read cursor, and decideWithLatest, since all three derive
// from the same `state.messages` array.
test("a thread with more than 200 messages opens showing the newest, and both the read cursor and decideWithLatest name it", async () => {
  const allMessages = Array.from({ length: 250 }, (_, index) => message({ id: `m-${index}` }));
  const getThread = vi.fn(async () => ({ thread: thread(), messages: allMessages }));
  const listMessagesAfter = vi.fn(async () => ({ thread_id: "t-1", after: "x", messages: [] }));
  const markThreadRead = vi.fn(async () => {});
  const decideThread = vi.fn(async () => thread({ decision_message_id: "m-249" }));
  const room = createRoom(deps({ getThread, listMessagesAfter, markThreadRead, decideThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(200));

  expect(room.getState().messages.at(-1)).toMatchObject({ id: "m-249" });
  expect(room.getState().messages[0]).toMatchObject({ id: "m-50" });
  expect(room.getState().messages.some((existing) => existing.id === "m-0")).toBe(false);

  expect(listMessagesAfter).not.toHaveBeenCalled();

  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-1", "m-249");

  await room.decideWithLatest();
  expect(decideThread).toHaveBeenCalledTimes(1);
  const [, , messageId] = decideThread.mock.calls[0] as unknown as [unknown, string, string];
  expect(messageId).toBe("m-249");
  room.close();
});

test("reply posts {details, intent} with no summary, to the active thread", async () => {
  const postMessage = vi.fn(async () => message());
  const room = await openedRoom({ postMessage });
  await room.reply("the deploy queue is stuck", "question");
  expect(postMessage).toHaveBeenCalledTimes(1);
  const [, threadId, body] = postMessage.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
  expect(threadId).toBe("t-1");
  expect(body).toEqual({ details: "the deploy queue is stuck", intent: "question" });
  expect(Object.hasOwn(body, "summary")).toBe(false);
  room.close();
});

test("a 422 (handoff to @all/@here) puts the exact server detail on state.error and leaves pending false", async () => {
  const detail = "A handoff cannot be sent to @all or @here. Name one agent.";
  const postMessage = vi.fn(async () => { throw new ApiError(422, detail); });
  const room = await openedRoom({ postMessage });
  await expect(room.reply("@all take a look", "handoff")).rejects.toThrow();
  expect(room.getState().error).toBe(detail);
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("a 409 (thread already decided) sets an error naming the thread as decided, not '[object Object]'", async () => {
  const postMessage = vi.fn(async () => {
    throw new ApiError(409, {
      message: "Thread is decided. Split a new thread from the decision to supersede it.",
      decision_message_id: "m-5",
    });
  });
  const room = await openedRoom({ postMessage });
  await expect(room.reply("one more thing", "fyi")).rejects.toThrow();
  expect(room.getState().error).toBe("Thread is decided. Split a new thread from the decision to supersede it.");
  expect(room.getState().error).toMatch(/decided/i);
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("a network throw (not an ApiError) also sets an error, leaves pending false, and rejects", async () => {
  const postMessage = vi.fn(async () => { throw new TypeError("fetch failed"); });
  const room = await openedRoom({ postMessage });
  await expect(room.reply("hello", "fyi")).rejects.toThrow("fetch failed");
  expect(room.getState().error).toBe("fetch failed");
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("a successful reply clears a prior error", async () => {
  const postMessage = vi.fn()
    .mockRejectedValueOnce(new ApiError(422, "nope, name one agent"))
    .mockResolvedValueOnce(message({ id: "m-100" }));
  const room = await openedRoom({ postMessage });
  await expect(room.reply("@all go", "handoff")).rejects.toThrow();
  expect(room.getState().error).toBe("nope, name one agent");
  await room.reply("just wren then", "handoff");
  expect(room.getState().error).toBeNull();
  room.close();
});

test("pending is true only for the span of the request", async () => {
  let resolvePost: (value: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((resolve) => { resolvePost = resolve; }));
  const room = await openedRoom({ postMessage });
  expect(room.getState().pending).toBe(false);
  const replyPromise = room.reply("hi", "fyi");
  expect(room.getState().pending).toBe(true);
  resolvePost(message());
  await replyPromise;
  expect(room.getState().pending).toBe(false);
  room.close();
});

// Asserts the log and the error, not just the rejection, so a regression
// that makes this guard throw before reaching room.reply.failed again is
// actually caught.
test("reply rejects when there is no active thread, and still logs room.reply.failed and sets state.error", async () => {
  const log = vi.fn();
  const room = createRoom(deps({ diagnostics: { log, tail: () => [] } }));
  await expect(room.reply("hi", "fyi")).rejects.toThrow();
  expect(log).toHaveBeenCalledWith("room.reply.failed", { threadId: null, status: undefined });
  expect(room.getState().error).toBe("no active thread to reply in");
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("a reply that settles after the active thread has changed clears pending without erasing the new thread's own error", async () => {
  let resolvePost: (value: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((resolve) => { resolvePost = resolve; }));
  const getThread = vi.fn(async (_options: unknown, threadId: string) => {
    if (threadId === "t-2") throw new Error("boom");
    return { thread: thread({ id: threadId }), messages: [] };
  });
  const room = await openedRoom({ postMessage, getThread });

  const replyPromise = room.reply("hi", "fyi");
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2");
  await vi.waitFor(() => expect(room.getState().error).toBe("could not load messages for this thread"));

  resolvePost(message({ id: "m-stale" }));
  await replyPromise;

  expect(room.getState().pending).toBe(false);
  expect(room.getState().messages.some((m) => (m as { id: string }).id === "m-stale")).toBe(false);
  expect(room.getState().error).toBe("could not load messages for this thread");
  room.close();
});

test("a reply that fails after the active thread has changed does not overwrite the new thread's own state.error, but still logs and rejects", async () => {
  let rejectPost: (error: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
  const getThread = vi.fn(async (_options: unknown, threadId: string) => {
    if (threadId === "t-2") throw new Error("boom");
    return { thread: thread({ id: threadId }), messages: [] };
  });
  const log = vi.fn();
  const room = await openedRoom({ postMessage, getThread, diagnostics: { log, tail: () => [] } });

  const replyPromise = room.reply("hi", "fyi");
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2");
  await vi.waitFor(() => expect(room.getState().error).toBe("could not load messages for this thread"));

  rejectPost(new ApiError(422, "A handoff cannot be sent to @all or @here. Name one agent."));
  await expect(replyPromise).rejects.toThrow();

  expect(log).toHaveBeenCalledWith("room.reply.failed", { threadId: "t-1", status: 422 });
  expect(room.getState().pending).toBe(false);
  expect(room.getState().error).toBe("could not load messages for this thread");
  room.close();
});

// The server broadcasts message.created to every subscriber including the
// sender's own socket, so both arrival orders need coverage: getting only
// one right doubles messages in the field under real network latency.

test("dedupe order A: the POST response lands, then the message.created broadcast for the same message arrives", async () => {
  const sent = message({ id: "m-201" });
  const postMessage = vi.fn(async () => sent);
  let emit: (event: unknown) => void = () => {};
  const room = await openedRoom({
    postMessage,
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  });
  await room.reply("hi", "fyi");
  expect(room.getState().messages).toHaveLength(1);
  emit({ type: "message.created", thread: { id: "t-1" }, message: sent });
  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-201" });
  room.close();
});

test("dedupe order B: the message.created broadcast arrives BEFORE the POST's own response resolves", async () => {
  const sent = message({ id: "m-202" });
  let resolvePost: (value: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((resolve) => { resolvePost = resolve; }));
  let emit: (event: unknown) => void = () => {};
  const room = await openedRoom({
    postMessage,
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  });

  const replyPromise = room.reply("hi", "fyi");
  emit({ type: "message.created", thread: { id: "t-1" }, message: sent });
  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().pending).toBe(true);

  resolvePost(sent);
  await replyPromise;
  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-202" });
  expect(room.getState().pending).toBe(false);
  room.close();
});

// activeThreadId is set (and Composer rendered) synchronously, before
// openThread's own history fetch resolves, so a reply can land while that
// fetch is still outstanding; loadInitialMessages's wholesale replace must
// not erase it.
test("a reply posted while the initial history fetch is still in flight survives that fetch resolving", async () => {
  let resolveHistory: (value: unknown) => void = () => {};
  const getThread = vi.fn(() => new Promise((resolve) => { resolveHistory = resolve; }));
  const sent = message({ id: "m-303" });
  const postMessage = vi.fn(async () => sent);
  const room = createRoom(deps({ getThread, postMessage }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await room.reply("hi", "fyi");
  expect(room.getState().messages).toHaveLength(1);

  resolveHistory({ thread: thread(), messages: [] });
  await vi.waitFor(() => expect(getThread).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-303" });
  room.close();
});

test("opening a thread marks it read with the newest fetched message's id", async () => {
  const markThreadRead = vi.fn(async () => {});
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" }), message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ markThreadRead, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  const [, threadId, lastReadMessageId] = markThreadRead.mock.calls[0] as unknown as [unknown, string, string | null];
  expect(threadId).toBe("t-1");
  expect(lastReadMessageId).toBe("m-2");
  room.close();
});

test("opening a thread with no messages marks it read with null", async () => {
  const markThreadRead = vi.fn(async () => {});
  const room = createRoom(deps({ markThreadRead }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-1", null);
  room.close();
});

test("a failed markThreadRead is swallowed, logged, and never blocks the thread from opening", async () => {
  const log = vi.fn();
  const markThreadRead = vi.fn(async () => {
    throw new Error("read cursor endpoint unavailable");
  });
  const room = createRoom(deps({ markThreadRead, diagnostics: { log, tail: () => [] } }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-1"));
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith(
    "room.thread.read_failed", expect.objectContaining({ threadId: "t-1" })
  ));
  // The empty messages array and null error confirm the thread genuinely
  // opened, not just that markThreadRead's failure didn't crash it.
  expect(room.getState().messages).toEqual([]);
  expect(room.getState().error).toBeNull();
  room.close();
});

test("openThread snapshots the thread's currently known message_count into readCounts", async () => {
  const listThreads = vi.fn(async () => [{ id: "t-1", topic: "port conflict", message_count: 7 }]);
  const room = createRoom(deps({ listThreads }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  expect(room.getState().readCounts).toEqual({ "t-1": 7 });
  room.close();
});

test("openThread closes whichever modal was open", async () => {
  const room = createRoom(deps());
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openOverlay();
  expect(room.getState().modal).toBe("threadPicker");
  room.openThread("t-1");
  expect(room.getState().modal).toBe("none");
  room.close();
});

test("openOverlay and closeModal toggle modal between none and threadPicker", () => {
  const room = createRoom(deps());
  expect(room.getState().modal).toBe("none");
  room.openOverlay();
  expect(room.getState().modal).toBe("threadPicker");
  room.closeModal();
  expect(room.getState().modal).toBe("none");
  room.close();
});

test("openConfirmDecision and closeModal toggle modal between none and confirmDecision", () => {
  const room = createRoom(deps());
  room.openConfirmDecision();
  expect(room.getState().modal).toBe("confirmDecision");
  room.closeModal();
  expect(room.getState().modal).toBe("none");
  room.close();
});

// POST /threads/{id}/decision requires message_id; decideWithLatest names
// state.messages.at(-1), not any other derivation of "latest".
test("decideWithLatest calls decideThread with the active thread and its newest known message id", async () => {
  const decideThread = vi.fn(async () => thread({ decision_message_id: "m-2", decided_by: "Matt" }));
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" }), message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ decideThread, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(2));

  await room.decideWithLatest();
  expect(decideThread).toHaveBeenCalledTimes(1);
  const [, threadId, messageId] = decideThread.mock.calls[0] as unknown as [unknown, string, string];
  expect(threadId).toBe("t-1");
  expect(messageId).toBe("m-2");
  room.close();
});

test("a successful decide merges the returned thread into state.threads and closes the modal", async () => {
  const decideThread = vi.fn(async () => thread({ decision_message_id: "m-2", decided_by: "Matt", status: "resolved" }));
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ decideThread, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));
  room.openConfirmDecision();

  await room.decideWithLatest();
  expect(room.getState().modal).toBe("none");
  expect(room.getState().error).toBeNull();
  expect(room.getState().threads[0]).toMatchObject({ decision_message_id: "m-2", decided_by: "Matt" });
  room.close();
});

test("pending is true only for the span of decideWithLatest's request", async () => {
  let resolveDecide: (value: unknown) => void = () => {};
  const decideThread = vi.fn(() => new Promise((resolve) => { resolveDecide = resolve; }));
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  expect(room.getState().pending).toBe(false);
  const decidePromise = room.decideWithLatest();
  expect(room.getState().pending).toBe(true);
  resolveDecide(thread({ decision_message_id: "m-1" }));
  await decidePromise;
  expect(room.getState().pending).toBe(false);
  room.close();
});

// The live UI never calls decideWithLatest against an empty thread (see
// ConfirmDecision.tsx), but this pins that it would still refuse to touch
// the server if it somehow did.
test("decideWithLatest against a thread with no messages rejects without calling decideThread", async () => {
  const decideThread = vi.fn(async () => thread());
  const room = createRoom(deps({ decideThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");

  await expect(room.decideWithLatest()).rejects.toThrow("nothing to decide with");
  expect(decideThread).not.toHaveBeenCalled();
  room.close();
});

test("decideWithLatest with no active thread rejects, logs, and never calls decideThread", async () => {
  const decideThread = vi.fn(async () => thread());
  const log = vi.fn();
  const room = createRoom(deps({ decideThread, diagnostics: { log, tail: () => [] } }));

  await expect(room.decideWithLatest()).rejects.toThrow("no active thread to decide");
  expect(decideThread).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith("room.decide.failed", { threadId: null, status: undefined });
  expect(room.getState().error).toBe("no active thread to decide");
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("a failing decide (409, already decided) sets state.error with the server's own wording and leaves modal open", async () => {
  const decideThread = vi.fn(async () => { throw new ApiError(409, "Thread is already decided."); });
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" })],
  }));
  const log = vi.fn();
  const room = createRoom(deps({ decideThread, getThread, diagnostics: { log, tail: () => [] } }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));
  room.openConfirmDecision();

  await expect(room.decideWithLatest()).rejects.toThrow();
  expect(room.getState().error).toBe("Thread is already decided.");
  expect(room.getState().modal).toBe("confirmDecision");
  expect(room.getState().pending).toBe(false);
  expect(log).toHaveBeenCalledWith("room.decide.failed", { threadId: "t-1", status: 409 });
  room.close();
});

test("a 422 (message_id not on this thread) also sets state.error with the server's own wording", async () => {
  const decideThread = vi.fn(async () => { throw new ApiError(422, "message_id does not belong to this thread."); });
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  await expect(room.decideWithLatest()).rejects.toThrow();
  expect(room.getState().error).toBe("message_id does not belong to this thread.");
  room.close();
});

test("a network throw (not an ApiError) also sets state.error and rejects", async () => {
  const decideThread = vi.fn(async () => { throw new TypeError("fetch failed"); });
  const getThread = vi.fn(async () => ({
    thread: thread(), messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  await expect(room.decideWithLatest()).rejects.toThrow("fetch failed");
  expect(room.getState().error).toBe("fetch failed");
  room.close();
});

// Same staleness pattern as reply(): outcome effects belong to whichever
// thread was active when the call was made, not whatever is active when it
// settles.
test("a decide that settles after the active thread has changed clears pending without touching the new thread's state", async () => {
  let resolveDecide: (value: unknown) => void = () => {};
  const decideThread = vi.fn(() => new Promise((resolve) => { resolveDecide = resolve; }));
  const listThreads = vi.fn(async () => [thread({ id: "t-1" }), thread({ id: "t-2", topic: "other" })]);
  const getThread = vi.fn(async (_options: unknown, threadId: string) => ({
    thread: thread({ id: threadId }), messages: threadId === "t-1" ? [message({ id: "m-1" })] : [],
  }));
  const room = createRoom(deps({ decideThread, listThreads, getThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(2));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  const decidePromise = room.decideWithLatest();
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2");
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-2"));

  resolveDecide(thread({ id: "t-1", decision_message_id: "m-1" }));
  await decidePromise;

  expect(room.getState().pending).toBe(false);
  expect(room.getState().modal).toBe("none");
  // Not merged in: t-1 was no longer active by the time this decide resolved.
  expect(room.getState().threads.find((t) => t.id === "t-1")?.decision_message_id).toBeNull();
  room.close();
});

test("openNewThread and closeModal toggle modal between none and newThread", () => {
  const room = createRoom(deps());
  expect(room.getState().modal).toBe("none");
  room.openNewThread();
  expect(room.getState().modal).toBe("newThread");
  room.closeModal();
  expect(room.getState().modal).toBe("none");
  room.close();
});

// summary is always derived via firstLine(details), the same rule the server
// applies to message headlines, never something the client types directly.
test("startThread creates a thread deriving summary from firstLine(details), posts the body to it, and opens it", async () => {
  const createThread = vi.fn(async () => thread({ id: "t-new", topic: "flaky CI" }));
  const postMessage = vi.fn(async () => message({ id: "m-1", thread_id: "t-new", details: "the flaky test is test_foo\nsecond line" }));
  const markThreadRead = vi.fn(async () => {});
  const room = createRoom(deps({ createThread, postMessage, markThreadRead }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  await room.startThread("flaky CI", "the flaky test is test_foo\nsecond line", "fyi");

  expect(createThread).toHaveBeenCalledTimes(1);
  const [, createBody] = createThread.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
  expect(createBody).toEqual({ topic: "flaky CI", summary: "the flaky test is test_foo" });

  expect(postMessage).toHaveBeenCalledTimes(1);
  const [, postedThreadId, postBody] = postMessage.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
  expect(postedThreadId).toBe("t-new");
  expect(postBody).toEqual({ details: "the flaky test is test_foo\nsecond line", intent: "fyi" });

  expect(room.getState().activeThreadId).toBe("t-new");
  expect(room.getState().modal).toBe("none");
  expect(room.getState().messages.at(-1)).toMatchObject({ id: "m-1" });
  expect(room.getState().threads.some((existing) => existing.id === "t-new")).toBe(true);
  expect(room.getState().pending).toBe(false);
  expect(room.getState().error).toBeNull();
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-new", "m-1"));
  room.close();
});

test("pending is true for the whole span of startThread's two calls", async () => {
  let resolveCreate: (value: unknown) => void = () => {};
  const createThread = vi.fn(() => new Promise((resolve) => { resolveCreate = resolve; }));
  const postMessage = vi.fn(async () => message({ id: "m-1", thread_id: "t-new" }));
  const room = createRoom(deps({ createThread, postMessage }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  expect(room.getState().pending).toBe(false);
  const startPromise = room.startThread("topic", "body", "fyi");
  expect(room.getState().pending).toBe(true);
  resolveCreate(thread({ id: "t-new", topic: "topic" }));
  await startPromise;
  expect(room.getState().pending).toBe(false);
  room.close();
});

test("when createThread fails, nothing opens, postMessage is never called, and the failure is logged and surfaced", async () => {
  const createThread = vi.fn(async () => { throw new ApiError(400, "bad repo reference"); });
  const postMessage = vi.fn(async () => message());
  const log = vi.fn();
  const room = createRoom(deps({ createThread, postMessage, diagnostics: { log, tail: () => [] } }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  const activeBefore = room.getState().activeThreadId;

  await expect(room.startThread("new topic", "the body", "fyi")).rejects.toThrow();

  expect(postMessage).not.toHaveBeenCalled();
  expect(room.getState().activeThreadId).toBe(activeBefore);
  expect(room.getState().error).toBe("bad repo reference");
  expect(room.getState().pending).toBe(false);
  expect(log).toHaveBeenCalledWith("room.startThread.create_failed", { status: 400 });
  room.close();
});

test("when postMessage fails after createThread succeeded, the new thread opens anyway and the error names the post failure", async () => {
  const createThread = vi.fn(async () => thread({ id: "t-new", topic: "flaky CI" }));
  const postMessage = vi.fn(async () => {
    throw new ApiError(422, "A handoff cannot be sent to @all or @here. Name one agent.");
  });
  const log = vi.fn();
  const room = createRoom(deps({ createThread, postMessage, diagnostics: { log, tail: () => [] } }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openNewThread();

  await expect(room.startThread("flaky CI", "the body", "handoff")).rejects.toThrow();

  expect(createThread).toHaveBeenCalledTimes(1);
  expect(room.getState().activeThreadId).toBe("t-new");
  expect(room.getState().threads.some((existing) => existing.id === "t-new")).toBe(true);
  expect(room.getState().modal).toBe("newThread"); // not closed, unlike the success case
  expect(room.getState().error).toBe("A handoff cannot be sent to @all or @here. Name one agent.");
  expect(room.getState().pending).toBe(false);
  expect(log).toHaveBeenCalledWith("room.startThread.post_failed", { threadId: "t-new", status: 422 });
  room.close();
});

// Retrying must call postMessage only; calling createThread again would
// silently leave a duplicate, empty thread behind.
test("retrying startThread after a postMessage failure does not call createThread again", async () => {
  const createThread = vi.fn(async () => thread({ id: "t-new", topic: "flaky CI" }));
  // Explicit return type, not inferred: a mock that only throws infers
  // `Promise<never>`, which would make the later `mockResolvedValueOnce`
  // below a type error.
  const postMessage = vi.fn(async (): Promise<ReturnType<typeof message>> => {
    throw new ApiError(500, "boom");
  });
  const room = createRoom(deps({ createThread, postMessage }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openNewThread();

  await expect(room.startThread("flaky CI", "the body", "fyi")).rejects.toThrow();
  expect(createThread).toHaveBeenCalledTimes(1);

  postMessage.mockResolvedValueOnce(message({ id: "m-1", thread_id: "t-new" }));
  await room.startThread("flaky CI", "the body", "fyi");

  expect(createThread).toHaveBeenCalledTimes(1);
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(room.getState().error).toBeNull();
  expect(room.getState().modal).toBe("none");
  room.close();
});

test("reopening the new-thread modal after an abandoned failed attempt creates a fresh thread rather than resuming the old one", async () => {
  const createThread = vi.fn()
    .mockResolvedValueOnce(thread({ id: "t-abandoned", topic: "first try" }))
    .mockResolvedValueOnce(thread({ id: "t-fresh", topic: "second try" }));
  const postMessage = vi.fn()
    .mockRejectedValueOnce(new ApiError(500, "boom"))
    .mockResolvedValueOnce(message({ id: "m-1", thread_id: "t-fresh" }));
  const room = createRoom(deps({ createThread, postMessage }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openNewThread();
  await expect(room.startThread("first try", "body one", "fyi")).rejects.toThrow();
  expect(room.getState().activeThreadId).toBe("t-abandoned");

  room.closeModal();
  room.openNewThread();
  await room.startThread("second try", "body two", "fyi");

  expect(createThread).toHaveBeenCalledTimes(2);
  const [, secondCreateBody] = createThread.mock.calls[1] as [unknown, Record<string, unknown>];
  expect(secondCreateBody).toEqual({ topic: "second try", summary: "body two" });
  expect(room.getState().activeThreadId).toBe("t-fresh");
  expect(room.getState().threads.some((existing) => existing.id === "t-fresh")).toBe(true);
  room.close();
});

// --- scrollback -----------------------------------------------------------

// Returns the id of the message sitting at the bottom edge of the visible
// window. Asserting on this rather than on scrollOffset itself keeps the
// anchoring tests honest: what matters is that the human keeps looking at the
// same message, not that a counter holds a particular value.
function anchoredMessageId(room: { getState(): { messages: { id: string }[]; scrollOffset: number } }) {
  const { messages, scrollOffset } = room.getState();
  return messages[messages.length - 1 - scrollOffset]?.id ?? null;
}

async function roomWithMessages(count: number) {
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-1"));
  for (let index = 0; index < count; index += 1) {
    emit({ type: "message.created", thread: { id: "t-1" }, message: message({ id: `m-${index}` }) });
  }
  return { room, emit };
}

test("starts out following the newest message", async () => {
  const { room } = await roomWithMessages(5);
  expect(room.getState().scrollOffset).toBe(0);
  expect(anchoredMessageId(room)).toBe("m-4");
  room.close();
});

test("scrollUp moves the window back toward older messages", async () => {
  const { room } = await roomWithMessages(5);
  room.scrollUp(2);
  expect(anchoredMessageId(room)).toBe("m-2");
  room.close();
});

test("scrollUp stops at the oldest message rather than running off the end", async () => {
  const { room } = await roomWithMessages(5);
  room.scrollUp(999);
  expect(anchoredMessageId(room)).toBe("m-0");
  room.close();
});

test("scrollDown moves back toward the newest and stops there", async () => {
  const { room } = await roomWithMessages(5);
  room.scrollUp(4);
  room.scrollDown(999);
  expect(room.getState().scrollOffset).toBe(0);
  expect(anchoredMessageId(room)).toBe("m-4");
  room.close();
});

test("scrollToBottom returns to following the live tail", async () => {
  const { room } = await roomWithMessages(5);
  room.scrollUp(3);
  room.scrollToBottom();
  expect(room.getState().scrollOffset).toBe(0);
  room.close();
});

// The whole point of scrollback: reading history must not be yanked away by
// the room staying busy underneath you.
test("a message arriving while scrolled back leaves the same message on screen", async () => {
  const { room, emit } = await roomWithMessages(5);
  room.scrollUp(2);
  const anchored = anchoredMessageId(room);
  emit({ type: "message.created", thread: { id: "t-1" }, message: message({ id: "m-new" }) });
  expect(anchoredMessageId(room)).toBe(anchored);
  room.close();
});

test("a message arriving while following the tail keeps following it", async () => {
  const { room, emit } = await roomWithMessages(5);
  emit({ type: "message.created", thread: { id: "t-1" }, message: message({ id: "m-new" }) });
  expect(room.getState().scrollOffset).toBe(0);
  expect(anchoredMessageId(room)).toBe("m-new");
  room.close();
});

test("opening a thread starts it at the newest message even if the last one was scrolled back", async () => {
  const { room } = await roomWithMessages(5);
  room.scrollUp(3);
  room.openThread("t-1");
  expect(room.getState().scrollOffset).toBe(0);
  room.close();
});

// --- unresolved mentions --------------------------------------------------

// The server has known this since #108. Nothing showed it to anyone, which is
// how four messages addressed to "kestral" were lost in one morning without
// their author ever finding out.
test("a reply naming someone who does not exist reports it", async () => {
  const room = await openedRoom({
    postMessage: async () => ({ ...message({ id: "m-1" }), unresolved_mentions: ["kestral"] }),
  });
  await room.reply("@kestral spec is approved", "fyi");
  expect(room.getState().unresolvedMentions).toEqual(["kestral"]);
  room.close();
});

test("a reply whose names all landed reports nothing", async () => {
  const room = await openedRoom({
    postMessage: async () => ({ ...message({ id: "m-1" }), unresolved_mentions: [] }),
  });
  await room.reply("@juniper looks right", "fyi");
  expect(room.getState().unresolvedMentions).toEqual([]);
  room.close();
});

// A warning that outlives the mistake it describes is its own kind of lie.
test("a later successful send clears an earlier warning", async () => {
  let unresolved: string[] = ["kestral"];
  const room = await openedRoom({
    postMessage: async () => ({ ...message({ id: `m-${Math.random()}` }), unresolved_mentions: unresolved }),
  });
  await room.reply("@kestral first try", "fyi");
  expect(room.getState().unresolvedMentions).toEqual(["kestral"]);
  unresolved = [];
  await room.reply("@kestrel second try", "fyi");
  expect(room.getState().unresolvedMentions).toEqual([]);
  room.close();
});

test("switching threads clears a warning from the thread you left", async () => {
  const room = await openedRoom({
    postMessage: async () => ({ ...message({ id: "m-1" }), unresolved_mentions: ["kestral"] }),
  });
  await room.reply("@kestral hello", "fyi");
  expect(room.getState().unresolvedMentions).toEqual(["kestral"]);
  room.openThread("t-1");
  expect(room.getState().unresolvedMentions).toEqual([]);
  room.close();
});

// A failed send tells you nothing about routing, so it must not overwrite what
// the last successful one reported.
test("a failed reply leaves an existing warning alone", async () => {
  let shouldFail = false;
  const room = await openedRoom({
    postMessage: async () => {
      if (shouldFail) throw new ApiError(500, "boom");
      return { ...message({ id: "m-1" }), unresolved_mentions: ["kestral"] };
    },
  });
  await room.reply("@kestral hello", "fyi");
  shouldFail = true;
  await expect(room.reply("try again", "fyi")).rejects.toThrow();
  expect(room.getState().unresolvedMentions).toEqual(["kestral"]);
  room.close();
});
