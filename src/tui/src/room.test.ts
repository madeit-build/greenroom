import { expect, test, vi } from "vitest";
import { createRoom } from "./room.js";

function deps(overrides = {}) {
  return {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [{ agent_handle: "h-wren", client_type: "agent" }],
    listThreads: async () => [{ id: "t-1", topic: "port conflict" }],
    listMessagesAfter: async () => ({ thread_id: "t-1", after: null, messages: [] }),
    connect: () => ({ close: () => {} }),
    ...overrides,
  } as never;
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
