import { ApiError } from "@greenroom/client";
import { expect, test, vi } from "vitest";
import { createRoom } from "./room.js";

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

// Shared by several reply() tests below: gets a room past its initial
// presence/threads load and into "t-1" open, so `reply()` has an active
// thread to post to.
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
  const listMessagesAfter = vi.fn(async () => ({ thread_id: "t-1", after: null, messages: [] }));
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    listMessagesAfter,
    connect: (_o: unknown, handlers: { onEvent: (e: unknown) => void }) => {
      emit = handlers.onEvent;
      return { close: () => {} };
    },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(listMessagesAfter).toHaveBeenCalled());
  const before = listMessagesAfter.mock.calls.length;
  emit({ type: "message.created", thread: { id: "t-1" }, message: { id: "m-9", details: "hi" } });
  expect(room.getState().messages.at(-1)).toMatchObject({ id: "m-9" });
  expect(listMessagesAfter.mock.calls.length).toBe(before);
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

// Not from the brief -- added in fix round 1 after a live run against a real
// server showed the reconnect refetch silently never fired. Drives the exact
// three-step sequence connectSocket's own retry loop produces (disconnected,
// then connecting, then connected -- see socket.ts's scheduleReconnect/open),
// not a shortcut two-step connecting->connected, because a two-step sequence
// would have passed against the original broken comparison
// (`state.status === "disconnected"` measured at the "connected" instant,
// which is never true since "connecting" always sits in between).
test("reconnecting after a drop refetches presence and threads, and catches up messages via the cursor", async () => {
  const listPresence = vi.fn(async () => [{ agent_handle: "h-wren", client_type: "agent" }]);
  const listThreads = vi.fn(async () => [{ id: "t-1", topic: "port conflict" }]);
  const listMessagesAfter = vi.fn(
    async (_options: unknown, _threadId: string, after: string | null) => (
      after === null
        ? { thread_id: "t-1", after: null, messages: [{ id: "m-1" }] }
        : { thread_id: "t-1", after, messages: [{ id: "m-2" }] }
    )
  );
  let status: (s: string, d?: string) => void = () => {};
  const room = createRoom(deps({
    listPresence,
    listThreads,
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
  expect(listMessagesAfter).toHaveBeenCalledTimes(1);

  status("connected");
  status("disconnected");
  status("connecting");
  status("connected");

  await vi.waitFor(() => expect(listPresence).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(listMessagesAfter).toHaveBeenCalledTimes(2));
  expect(listMessagesAfter.mock.calls[1]?.[2]).toBe("m-1");
  expect(room.getState().messages.map((message) => message.id)).toEqual(["m-1", "m-2"]);
  room.close();
});

// Task 11: reply()

test("reply posts {details, intent} with no summary, to the active thread", async () => {
  const postMessage = vi.fn(async () => message());
  const room = await openedRoom({ postMessage });
  await room.reply("the deploy queue is stuck", "question");
  expect(postMessage).toHaveBeenCalledTimes(1);
  const [, threadId, body] = postMessage.mock.calls[0] as [unknown, string, Record<string, unknown>];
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

// Fix round 1: the "no active thread" guard used to throw BEFORE the
// try/catch, so this one failure path never reached room.reply.failed or
// state.error even though every other reply() failure does. The plan's
// Interfaces block requires room.reply.failed unconditionally -- this
// asserts the log and the error, not just the rejection, so a regression
// that reintroduces the early throw is actually caught.
test("reply rejects when there is no active thread, and still logs room.reply.failed and sets state.error", async () => {
  const log = vi.fn();
  const room = createRoom(deps({ diagnostics: { log, tail: () => [] } }));
  await expect(room.reply("hi", "fyi")).rejects.toThrow();
  expect(log).toHaveBeenCalledWith("room.reply.failed", { threadId: null, status: undefined });
  expect(room.getState().error).toBe("no active thread to reply in");
  expect(room.getState().pending).toBe(false);
  room.close();
});

// Fix round 1: a stale reply settling after the active thread has changed
// must still clear `pending` (it tracks "has this specific request settled
// yet", not which thread is displayed) but must NOT stomp whatever error
// the *new* thread has already put on state.error -- the same staleness
// class loadMessages/appendMessageIfNew already guard against, applied to
// reply()'s own success branch.
test("a reply that settles after the active thread has changed clears pending without erasing the new thread's own error", async () => {
  let resolvePost: (value: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((resolve) => { resolvePost = resolve; }));
  const listMessagesAfter = vi.fn(async (_options: unknown, threadId: string) => {
    if (threadId === "t-2") throw new Error("boom");
    return { thread_id: threadId, after: null, messages: [] };
  });
  const room = await openedRoom({ postMessage, listMessagesAfter }); // opens t-1

  const replyPromise = room.reply("hi", "fyi"); // in flight for t-1
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2"); // switches away while the t-1 reply is still outstanding
  await vi.waitFor(() => expect(room.getState().error).toBe("could not load messages for this thread"));

  resolvePost(message({ id: "m-stale" })); // the stale t-1 reply finally resolves
  await replyPromise;

  expect(room.getState().pending).toBe(false); // cleared regardless of the thread switch
  expect(room.getState().messages.some((m) => (m as { id: string }).id === "m-stale")).toBe(false);
  expect(room.getState().error).toBe("could not load messages for this thread"); // t-2's own error survives
  room.close();
});

// Fix round 2: the mirror image of the test above, for the catch branch
// instead of the success branch -- a reply that FAILS after the active
// thread has changed must not overwrite the new thread's own state.error
// with the stale thread's failure message. `room.reply.failed` must still
// log and the call's own promise must still reject either way (this
// specific request really did fail, regardless of what's on screen now).
test("a reply that fails after the active thread has changed does not overwrite the new thread's own state.error, but still logs and rejects", async () => {
  let rejectPost: (error: unknown) => void = () => {};
  const postMessage = vi.fn(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
  const listMessagesAfter = vi.fn(async (_options: unknown, threadId: string) => {
    if (threadId === "t-2") throw new Error("boom");
    return { thread_id: threadId, after: null, messages: [] };
  });
  const log = vi.fn();
  const room = await openedRoom({ postMessage, listMessagesAfter, diagnostics: { log, tail: () => [] } }); // opens t-1

  const replyPromise = room.reply("hi", "fyi"); // in flight for t-1
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2"); // switches away while the t-1 reply is still outstanding
  await vi.waitFor(() => expect(room.getState().error).toBe("could not load messages for this thread"));

  rejectPost(new ApiError(422, "A handoff cannot be sent to @all or @here. Name one agent.")); // the stale t-1 reply finally fails
  await expect(replyPromise).rejects.toThrow(); // this call's own caller still sees its own rejection

  expect(log).toHaveBeenCalledWith("room.reply.failed", { threadId: "t-1", status: 422 }); // still logged
  expect(room.getState().pending).toBe(false); // cleared regardless of the thread switch
  expect(room.getState().error).toBe("could not load messages for this thread"); // t-2's own error survives, not stomped
  room.close();
});

// The brief's hardest assertion: the server broadcasts message.created to
// every subscriber including the sender's own socket, so the message this
// reply posts arrives back over the websocket too. Both possible arrival
// orders are exercised -- getting only one right is exactly the kind of bug
// that "passes in a unit test, doubles messages in the field under real
// latency" (see the brief).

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
  // The broadcast for this exact message wins the race and arrives first.
  emit({ type: "message.created", thread: { id: "t-1" }, message: sent });
  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().pending).toBe(true); // the POST itself hasn't settled yet

  resolvePost(sent);
  await replyPromise;
  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-202" });
  expect(room.getState().pending).toBe(false);
  room.close();
});

// A third, related race this task's own reply() makes newly reachable: the
// initial history fetch openThread() kicks off (`after: null`) is still in
// flight the instant Composer can post, because activeThreadId is set (and
// Composer rendered) synchronously, before that fetch resolves. Confirms
// the wholesale-replace in loadMessages' `after === null` branch doesn't
// erase a message reply() (or a broadcast) added while the fetch was still
// outstanding.
test("a reply posted while the initial history fetch is still in flight survives that fetch resolving", async () => {
  let resolveHistory: (value: unknown) => void = () => {};
  const listMessagesAfter = vi.fn(() => new Promise((resolve) => { resolveHistory = resolve; }));
  const sent = message({ id: "m-303" });
  const postMessage = vi.fn(async () => sent);
  const room = createRoom(deps({ listMessagesAfter, postMessage }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1"); // kicks off the (still-pending) initial history fetch
  await room.reply("hi", "fyi"); // lands while that fetch is still outstanding
  expect(room.getState().messages).toHaveLength(1);

  resolveHistory({ thread_id: "t-1", after: null, messages: [] }); // the stale, now-resolving fetch
  await vi.waitFor(() => expect(listMessagesAfter).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 0)); // let its setState land

  expect(room.getState().messages).toHaveLength(1);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-303" });
  room.close();
});

// Task 12: openThread, openOverlay/closeOverlay, and the read cursor

test("opening a thread marks it read with the newest fetched message's id", async () => {
  const markThreadRead = vi.fn(async () => {});
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" }), message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ markThreadRead, listMessagesAfter }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  const [, threadId, lastReadMessageId] = markThreadRead.mock.calls[0] as [unknown, string, string | null];
  expect(threadId).toBe("t-1");
  expect(lastReadMessageId).toBe("m-2");
  room.close();
});

test("opening a thread with no messages marks it read with null", async () => {
  const markThreadRead = vi.fn(async () => {});
  // The base fixture's listMessagesAfter already returns an empty page.
  const room = createRoom(deps({ markThreadRead }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));

  room.openThread("t-1");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalled());
  expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-1", null);
  room.close();
});

// The brief's core requirement for this endpoint: POST /threads/{id}/read is
// bookkeeping, not a gate. A human reading a thread must never depend on the
// server successfully recording that they did.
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
  // The thread is genuinely open, not just "not crashed": its own (empty)
  // message load landed, and the read-cursor failure never became a visible
  // state.error the way a reply()/postMessage failure would.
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

// Task 13: openConfirmDecision, decideWithLatest, and closeModal.

test("openConfirmDecision and closeModal toggle modal between none and confirmDecision", () => {
  const room = createRoom(deps());
  room.openConfirmDecision();
  expect(room.getState().modal).toBe("confirmDecision");
  room.closeModal();
  expect(room.getState().modal).toBe("none");
  room.close();
});

// The plan's central design constraint: POST /threads/{id}/decision
// requires message_id (DecideThreadRequest, agent_collab/models.py:119-120)
// -- decideWithLatest names state.messages.at(-1), the newest message this
// client's own live view has for the active thread, not some other
// derivation.
test("decideWithLatest calls decideThread with the active thread and its newest known message id", async () => {
  const decideThread = vi.fn(async () => thread({ decision_message_id: "m-2", decided_by: "Matt" }));
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" }), message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ decideThread, listMessagesAfter }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(2));

  await room.decideWithLatest();
  expect(decideThread).toHaveBeenCalledTimes(1);
  const [, threadId, messageId] = decideThread.mock.calls[0] as [unknown, string, string];
  expect(threadId).toBe("t-1");
  expect(messageId).toBe("m-2");
  room.close();
});

test("a successful decide merges the returned thread into state.threads and closes the modal", async () => {
  const decideThread = vi.fn(async () => thread({ decision_message_id: "m-2", decided_by: "Matt", status: "resolved" }));
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-2" })],
  }));
  const room = createRoom(deps({ decideThread, listMessagesAfter }));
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
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, listMessagesAfter }));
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

// Requirement 2 from the task: an empty thread has nothing to decide with.
// decideWithLatest itself still rejects if ever called in that state (the
// live UI never calls it there -- see ConfirmDecision.tsx), but the point of
// this test is the other half: the server is never touched.
test("decideWithLatest against a thread with no messages rejects without calling decideThread", async () => {
  const decideThread = vi.fn(async () => thread());
  const room = createRoom(deps({ decideThread }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1"); // the base fixture's listMessagesAfter returns an empty page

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

// Requirement 5: a failing decide must surface and must not lose the
// human's place -- surfacing is state.error; "not lose the human's place"
// is state.modal staying exactly where it was (unlike the success test
// above, this one asserts modal is UNCHANGED, not closed).
test("a failing decide (409, already decided) sets state.error with the server's own wording and leaves modal open", async () => {
  const decideThread = vi.fn(async () => { throw new ApiError(409, "Thread is already decided."); });
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" })],
  }));
  const log = vi.fn();
  const room = createRoom(deps({ decideThread, listMessagesAfter, diagnostics: { log, tail: () => [] } }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));
  room.openConfirmDecision();

  await expect(room.decideWithLatest()).rejects.toThrow();
  expect(room.getState().error).toBe("Thread is already decided.");
  expect(room.getState().modal).toBe("confirmDecision"); // not closed -- the human's place is preserved
  expect(room.getState().pending).toBe(false);
  expect(log).toHaveBeenCalledWith("room.decide.failed", { threadId: "t-1", status: 409 });
  room.close();
});

test("a 422 (message_id not on this thread) also sets state.error with the server's own wording", async () => {
  const decideThread = vi.fn(async () => { throw new ApiError(422, "message_id does not belong to this thread."); });
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, listMessagesAfter }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  await expect(room.decideWithLatest()).rejects.toThrow();
  expect(room.getState().error).toBe("message_id does not belong to this thread.");
  room.close();
});

test("a network throw (not an ApiError) also sets state.error and rejects", async () => {
  const decideThread = vi.fn(async () => { throw new TypeError("fetch failed"); });
  const listMessagesAfter = vi.fn(async () => ({
    thread_id: "t-1", after: null, messages: [message({ id: "m-1" })],
  }));
  const room = createRoom(deps({ decideThread, listMessagesAfter }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  await expect(room.decideWithLatest()).rejects.toThrow("fetch failed");
  expect(room.getState().error).toBe("fetch failed");
  room.close();
});

// Same staleness class reply() already guards against: the active thread
// can change while the decide POST is still in flight. `pending` clears
// either way; the thread-list merge, `error: null`, and closing the modal
// all belong to whichever thread/modal was active when the call was MADE,
// not whatever is on screen when it happens to settle.
test("a decide that settles after the active thread has changed clears pending without touching the new thread's state", async () => {
  let resolveDecide: (value: unknown) => void = () => {};
  const decideThread = vi.fn(() => new Promise((resolve) => { resolveDecide = resolve; }));
  const listThreads = vi.fn(async () => [thread({ id: "t-1" }), thread({ id: "t-2", topic: "other" })]);
  const listMessagesAfter = vi.fn(async (_options: unknown, threadId: string) => ({
    thread_id: threadId, after: null, messages: threadId === "t-1" ? [message({ id: "m-1" })] : [],
  }));
  const room = createRoom(deps({ decideThread, listThreads, listMessagesAfter }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(2));
  room.openThread("t-1");
  await vi.waitFor(() => expect(room.getState().messages).toHaveLength(1));

  const decidePromise = room.decideWithLatest(); // in flight for t-1
  expect(room.getState().pending).toBe(true);

  room.openThread("t-2"); // switches away while the t-1 decide is still outstanding
  await vi.waitFor(() => expect(room.getState().activeThreadId).toBe("t-2"));

  resolveDecide(thread({ id: "t-1", decision_message_id: "m-1" })); // the stale t-1 decide finally resolves
  await decidePromise;

  expect(room.getState().pending).toBe(false); // cleared regardless of the thread switch
  expect(room.getState().modal).toBe("none"); // t-2's own modal state, untouched by the stale settle
  expect(room.getState().threads.find((t) => t.id === "t-1")?.decision_message_id).toBeNull(); // not merged in
  room.close();
});
