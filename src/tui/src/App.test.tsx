import { render } from "ink-testing-library";
import { expect, test, vi } from "vitest";
import type { RoomState } from "./room.js";
import type { ThreadRecord, MessageRecord } from "@greenroom/client";
import { App, RoomView } from "./App.js";

function state(overrides: Partial<RoomState> = {}): RoomState {
  return {
    status: "connected",
    presence: [],
    threads: [],
    activeThreadId: null,
    messages: [],
    error: null,
    identities: [],
    ...overrides,
  };
}

function thread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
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

function message(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m-1", thread_id: "t-1", author: "h-someone", author_avatar: null, summary: null,
    details: "hello there", action_requested: null, artifacts: [], intent: "fyi",
    created_at: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

test("always renders the header, regardless of RoomState", () => {
  const { lastFrame } = render(<RoomView state={state()} you="h-me" />);
  expect(lastFrame()).toContain("Greenroom");
});

test("with no active thread and no threads, shows the empty-threads fallback and not the feed or composer", () => {
  const { lastFrame } = render(<RoomView state={state()} you="h-me" />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("No threads yet.");
  expect(frame).not.toContain("No messages yet."); // Feed's own empty state, must not also be mounted
  expect(frame).not.toContain("type a reply"); // Composer's placeholder
});

test("with no active thread but open threads, lists them and still shows neither the feed nor the composer", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        threads: [
          thread({ id: "t-1", topic: "port conflict", status: "open", message_count: 3 }),
          thread({ id: "t-2", topic: "renamed the service", status: "resolved", message_count: 1 }),
        ],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("port conflict");
  expect(frame).toContain("(3 msgs)");
  expect(frame).toContain("renamed the service");
  expect(frame).toContain("(1 msg)");
  expect(frame).toContain("✔"); // resolved marker
  expect(frame).toContain("○"); // open marker
  expect(frame).not.toContain("type a reply");
});

test("with an active thread, renders the feed and the reply composer instead of the threads fallback", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", topic: "port conflict" })],
        messages: [message({ details: "the deploy queue is stuck" })],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("the deploy queue is stuck"); // Feed rendered the message
  expect(frame).toContain("type a reply"); // Composer's placeholder, one field (reply)
  expect(frame).not.toContain("No threads yet.");
});

test("surfaces state.error regardless of which branch is active", () => {
  const withoutError = render(<RoomView state={state({ error: null })} you="h-me" />);
  expect(withoutError.lastFrame() ?? "").not.toMatch(/could not/);

  const withError = render(
    <RoomView state={state({ error: "could not load messages for this thread" })} you="h-me" />
  );
  expect(withError.lastFrame() ?? "").toContain("could not load messages for this thread");
});

// The one test that goes through the real `App`, not `RoomView` directly --
// confirming the Room lifecycle wiring (createRoom, subscribe, the async
// presence/threads/identities loads) still lands the right state on screen.
// Everything branch-specific above is covered against RoomView because nothing
// in this tree can drive a live App into the activeThreadId-set branch yet
// (see the comment on RoomView in App.tsx) -- this test only needs to reach
// the reachable branch (no active thread, threads loaded).
test("App wires a live room through to RoomView", async () => {
  const deps = {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [],
    listThreads: async () => [thread({ id: "t-1", topic: "the actual room's thread" })],
    listMessagesAfter: async () => ({ thread_id: "t-1", after: null, messages: [] }),
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain("the actual room's thread");
  });
});
