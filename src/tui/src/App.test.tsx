import { render } from "ink-testing-library";
import { expect, test, vi } from "vitest";
import type { RoomState } from "./room.js";
import { ApiError, type ThreadRecord, type MessageRecord } from "@greenroom/client";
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
    pending: false,
    modal: "none",
    readCounts: {},
    scrollOffset: 0,
    unresolvedMentions: [],
    ...overrides,
  };
}

// onReply is a required prop; tests that don't care about the reply flow still need a
// well-typed no-op.
const noopReply = async () => {};

// Same rationale: RoomView's useInput is mounted unconditionally, so every test needs these
// well-typed even if it doesn't exercise Ctrl-K/Ctrl-R/Ctrl-N.
const noopThreadCallbacks = {
  onPickThread: () => {},
  onOpenOverlay: () => {},
  onOpenConfirmDecision: () => {},
  onOpenNewThread: () => {},
  onDismissModal: () => {},
  onDecideWithLatest: async () => {},
  onStartThread: async () => {},
  onScrollUp: () => {},
  onScrollDown: () => {},
  onScrollToBottom: () => {},
};

async function waitForFrame(lastFrame: () => string | undefined, needle: string): Promise<void> {
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain(needle);
  });
}

// Real keystrokes arrive as separate event-loop turns; firing writes back-to-back with no
// yield between them can outrun a state update mid-batch.
async function press(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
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
  const { lastFrame } = render(<RoomView state={state()} you="h-me" onReply={noopReply} {...noopThreadCallbacks} />);
  expect(lastFrame()).toContain("Greenroom");
});

test("with no active thread and no threads, shows the empty-threads fallback and not the feed or composer", () => {
  const { lastFrame } = render(<RoomView state={state()} you="h-me" onReply={noopReply} {...noopThreadCallbacks} />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("No threads yet.");
  expect(frame).not.toContain("No messages yet.");
  expect(frame).not.toContain("type a reply");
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
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("port conflict");
  expect(frame).toContain("(3 msgs)");
  expect(frame).toContain("renamed the service");
  expect(frame).toContain("(1 msg)");
  expect(frame).toContain("✔");
  expect(frame).toContain("○");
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
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("the deploy queue is stuck");
  expect(frame).toContain("type a reply");
  expect(frame).not.toContain("No threads yet.");
});

// Proves the overlay branch really swaps out Feed+Composer, not just draws over them.
test("with modal set to threadPicker, renders the thread overlay instead of the feed and composer", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        modal: "threadPicker",
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", topic: "port conflict" })],
        messages: [message({ details: "should not be visible while the overlay is up" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("port conflict");
  expect(frame).not.toContain("should not be visible");
  expect(frame).not.toContain("type a reply");
});

// Uses a state with no active thread at all: picking the very first thread is exactly what
// the overlay is for too.
test("Ctrl-K calls onOpenOverlay", async () => {
  const onOpenOverlay = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({ threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenOverlay={onOpenOverlay}
    />
  );
  await press(stdin, "\x0b"); // Ctrl-K
  expect(onOpenOverlay).toHaveBeenCalledTimes(1);
});

test("Ctrl-K is a no-op while the overlay is already open or a reply is pending", async () => {
  const onOpenOverlay = vi.fn();
  const { stdin, rerender } = render(
    <RoomView
      state={state({ modal: "threadPicker", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenOverlay={onOpenOverlay}
    />
  );
  await press(stdin, "\x0b");
  expect(onOpenOverlay).not.toHaveBeenCalled();

  rerender(
    <RoomView
      state={state({ pending: true, activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenOverlay={onOpenOverlay}
    />
  );
  await press(stdin, "\x0b");
  expect(onOpenOverlay).not.toHaveBeenCalled();
});

test("surfaces state.error regardless of which branch is active", () => {
  const withoutError = render(
    <RoomView state={state({ error: null })} you="h-me" onReply={noopReply} {...noopThreadCallbacks} />
  );
  expect(withoutError.lastFrame() ?? "").not.toMatch(/could not/);

  const withError = render(
    <RoomView
      state={state({ error: "could not load messages for this thread" })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  expect(withError.lastFrame() ?? "").toContain("could not load messages for this thread");
});

test("with an active thread, state.error renders inside the composer and not as a separate bottom line", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1" })],
        error: "A handoff cannot be sent to @all or @here. Name one agent.",
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  const occurrences = frame.split("Name one agent.").length - 1;
  expect(occurrences).toBe(1);
});

// One of two tests that drive the real App (createRoom's live wiring) instead of RoomView
// directly. This one only needs the no-active-thread branch; the next drives the same live
// App all the way into the activeThreadId-set branch.
test("App wires a live room through to RoomView", async () => {
  const deps = {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [],
    listThreads: async () => [thread({ id: "t-1", topic: "the actual room's thread" })],
    getThread: async () => ({ thread: thread({ id: "t-1", topic: "the actual room's thread" }), messages: [] }),
    listMessagesAfter: async () => ({ thread_id: "t-1", after: "x", messages: [] }),
    postMessage: async () => message(),
    markThreadRead: async () => {},
    decideThread: async () => thread(),
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain("the actual room's thread");
  });
});

test("Ctrl-K then Enter opens a thread through a live App, reaching Feed and Composer", async () => {
  const markThreadRead = vi.fn(async () => {});
  const deps = {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [],
    listThreads: async () => [thread({ id: "t-1", topic: "the actual room's thread" })],
    getThread: async () => ({ thread: thread({ id: "t-1", topic: "the actual room's thread" }), messages: [] }),
    listMessagesAfter: async () => ({ thread_id: "t-1", after: "x", messages: [] }),
    postMessage: async () => message(),
    markThreadRead,
    decideThread: async () => thread(),
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame, stdin } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("the actual room's thread"));

  await press(stdin, "\x0b"); // Ctrl-K
  await waitForFrame(lastFrame, "Threads");

  await press(stdin, "\r"); // Enter picks the only (pre-selected) thread
  await waitForFrame(lastFrame, "type a reply");
  expect(lastFrame() ?? "").not.toContain("Threads");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalledWith(
    expect.anything(), "t-1", null
  ));
});

// Composer wiring: submitting a reply through RoomView.

test("submitting a reply calls onReply with the typed details and current intent, and clears the draft on success", async () => {
  const onReply = vi.fn(async () => {});
  const { lastFrame, stdin } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={onReply}
      {...noopThreadCallbacks}
    />
  );
  await press(stdin, "the deploy queue is stuck");
  await waitForFrame(lastFrame, "the deploy queue is stuck");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => {
    expect(onReply).toHaveBeenCalledWith("the deploy queue is stuck", "fyi");
  });
  await waitForFrame(lastFrame, "type a reply");
  expect(lastFrame() ?? "").not.toContain("the deploy queue is stuck");
});

// Exercises the real submit path (type -> Ctrl-S -> a rejected onReply), mirroring how App
// actually drives this: onReply rejects, and the caller re-renders RoomView with the updated
// state, matching App's subscription to room.
test("a failed reply leaves the typed draft on screen and surfaces the error inside the composer", async () => {
  const onReply = vi.fn(async () => {
    throw new ApiError(422, "A handoff cannot be sent to @all or @here. Name one agent.");
  });
  const activeState = state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={onReply} {...noopThreadCallbacks} />
  );
  await press(stdin, "@all please take a look");
  await waitForFrame(lastFrame, "@all please take a look");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => expect(onReply).toHaveBeenCalledTimes(1));
  // A zero-delay tick, not a guess: onReply's rejection handling is ordinary microtask work
  // that a macrotask tick is spec-guaranteed to run after.
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "A handoff cannot be sent to @all or @here. Name one agent." }}
      you="h-me"
      onReply={onReply}
      {...noopThreadCallbacks}
    />
  );
  await waitForFrame(lastFrame, "Name one agent.");
  expect(lastFrame() ?? "").toContain("@all please take a look");
});

test("a failed reply from a network throw also leaves the typed draft on screen", async () => {
  const onReply = vi.fn(async () => {
    throw new TypeError("fetch failed");
  });
  const activeState = state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={onReply} {...noopThreadCallbacks} />
  );
  await press(stdin, "a network blip should not eat this");
  await waitForFrame(lastFrame, "a network blip should not eat this");
  stdin.write("\x13");
  await vi.waitFor(() => expect(onReply).toHaveBeenCalledTimes(1));
  // A zero-delay tick, not a guess: onReply's rejection handling is ordinary microtask work
  // that a macrotask tick is spec-guaranteed to run after.
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "fetch failed" }}
      you="h-me"
      onReply={onReply}
      {...noopThreadCallbacks}
    />
  );
  await waitForFrame(lastFrame, "fetch failed");
  expect(lastFrame() ?? "").toContain("a network blip should not eat this");
});

// 409 is arguably the refusal most likely to surprise a human: the thread was open and
// accepting replies right up until the moment they hit send.
test("a failed reply from a 409 (thread already decided) also leaves the typed draft on screen", async () => {
  const onReply = vi.fn(async () => {
    throw new ApiError(409, {
      message: "Thread is decided. Split a new thread from the decision to supersede it.",
      decision_message_id: "m-5",
    });
  });
  const activeState = state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={onReply} {...noopThreadCallbacks} />
  );
  await press(stdin, "one more thing before this closes out");
  await waitForFrame(lastFrame, "one more thing before this closes out");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => expect(onReply).toHaveBeenCalledTimes(1));
  // A zero-delay tick, not a guess: onReply's rejection handling is ordinary microtask work
  // that a macrotask tick is spec-guaranteed to run after.
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "Thread is decided. Split a new thread from the decision to supersede it." }}
      you="h-me"
      onReply={onReply}
      {...noopThreadCallbacks}
    />
  );
  await waitForFrame(lastFrame, "Thread is decided.");
  expect(lastFrame() ?? "").toContain("one more thing before this closes out");
});

test("state.pending renders the composer as busy", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })], pending: true })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  expect((lastFrame() ?? "").toLowerCase()).toMatch(/sending|pending/);
});

// Composer.test.tsx covers the swallow-while-busy case; this only tests the not-busy path.
test("Escape (when not busy) discards the draft via onCancel", async () => {
  const { lastFrame, stdin } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  await press(stdin, "second-guessing this one");
  await waitForFrame(lastFrame, "second-guessing this one");
  stdin.write("\x1b"); // Escape
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").not.toContain("second-guessing this one");
  });
  expect(lastFrame() ?? "").toContain("type a reply");
});

// Ctrl-R, ConfirmDecision, and the decided banner.

test("Ctrl-R calls onOpenConfirmDecision for an active, undecided thread", async () => {
  const onOpenConfirmDecision = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenConfirmDecision={onOpenConfirmDecision}
    />
  );
  await press(stdin, "\x12"); // Ctrl-R
  expect(onOpenConfirmDecision).toHaveBeenCalledTimes(1);
});

test("Ctrl-R is a no-op with no active thread", async () => {
  const onOpenConfirmDecision = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({ threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenConfirmDecision={onOpenConfirmDecision}
    />
  );
  await press(stdin, "\x12");
  expect(onOpenConfirmDecision).not.toHaveBeenCalled();
});

// Blocked at the same guard as "modal already open"/"pending", not by ConfirmDecision itself
// refusing to render for a decided thread.
test("Ctrl-R is a no-op once the active thread is already decided", async () => {
  const onOpenConfirmDecision = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", decision_message_id: "m-1", decided_by: "Matt" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenConfirmDecision={onOpenConfirmDecision}
    />
  );
  await press(stdin, "\x12");
  expect(onOpenConfirmDecision).not.toHaveBeenCalled();
});

test("Ctrl-R is a no-op while a modal is already open or a request is pending", async () => {
  const onOpenConfirmDecision = vi.fn();
  const { stdin, rerender } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })], modal: "threadPicker" })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenConfirmDecision={onOpenConfirmDecision}
    />
  );
  await press(stdin, "\x12");
  expect(onOpenConfirmDecision).not.toHaveBeenCalled();

  rerender(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })], pending: true })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenConfirmDecision={onOpenConfirmDecision}
    />
  );
  await press(stdin, "\x12");
  expect(onOpenConfirmDecision).not.toHaveBeenCalled();
});

test("with modal confirmDecision, renders the prompt quoting the newest message with its resolved display name", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        modal: "confirmDecision",
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1" })],
        messages: [message({ id: "m-1", author: "h-wren", details: "first" }), message({ id: "m-2", author: "h-wren", details: "ship it" })],
        identities: [{ handle: "h-wren", display_name: "Wren", avatar: null }],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain('decide with Wren: "ship it"? y/n');
  expect(frame).not.toContain("type a reply");
  expect(frame).not.toContain("first");
});

test("with modal confirmDecision and no messages, renders 'nothing to decide with'", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({ modal: "confirmDecision", activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  expect(lastFrame() ?? "").toContain("nothing to decide with");
});

test("pressing y in the confirm prompt calls onDecideWithLatest", async () => {
  const onDecideWithLatest = vi.fn(async () => {});
  const { stdin } = render(
    <RoomView
      state={state({
        modal: "confirmDecision", activeThreadId: "t-1", threads: [thread({ id: "t-1" })],
        messages: [message({ id: "m-1" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onDecideWithLatest={onDecideWithLatest}
    />
  );
  await press(stdin, "y");
  expect(onDecideWithLatest).toHaveBeenCalledTimes(1);
});

test("pressing n in the confirm prompt calls onDismissModal, not onDecideWithLatest", async () => {
  const onDecideWithLatest = vi.fn(async () => {});
  const onDismissModal = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        modal: "confirmDecision", activeThreadId: "t-1", threads: [thread({ id: "t-1" })],
        messages: [message({ id: "m-1" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onDecideWithLatest={onDecideWithLatest}
      onDismissModal={onDismissModal}
    />
  );
  await press(stdin, "n");
  expect(onDismissModal).toHaveBeenCalledTimes(1);
  expect(onDecideWithLatest).not.toHaveBeenCalled();
});

// onDecideWithLatest rejecting leaves state.modal untouched, so this asserts the prompt stays
// mounted with the error next to it, not just that the promise settled.
test("a failing decide leaves the confirm prompt mounted with the error inside it", async () => {
  const onDecideWithLatest = vi.fn(async () => {
    throw new Error("Thread is already decided.");
  });
  const activeState = state({
    modal: "confirmDecision", activeThreadId: "t-1", threads: [thread({ id: "t-1" })],
    messages: [message({ id: "m-1", details: "ship it" })],
  });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onDecideWithLatest={onDecideWithLatest} />
  );
  await press(stdin, "y");
  await vi.waitFor(() => expect(onDecideWithLatest).toHaveBeenCalledTimes(1));
  // A zero-delay tick, not a guess: onDecideWithLatest's rejection handling is ordinary
  // microtask work that a macrotask tick is spec-guaranteed to run after.
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "Thread is already decided." }}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onDecideWithLatest={onDecideWithLatest}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Thread is already decided.");
  expect(frame).toContain('decide with');
});

test("a decided thread shows the decided banner instead of the composer", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", decision_message_id: "m-1", decided_by: "Matt" })],
        messages: [message({ id: "m-1", details: "ship it" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("decided by Matt");
  expect(frame).toContain('"ship it"');
  expect(frame).not.toContain("type a reply");
});

test("a decided thread with no matching message in state still renders a banner, without a quote", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", decision_message_id: "m-missing", decided_by: "Matt" })],
        messages: [],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("decided by Matt");
  expect(frame).not.toContain("type a reply");
});

test("Ctrl-R then y decides a thread through a live App, reaching the decided banner", async () => {
  const decideThread = vi.fn(async () => thread({
    id: "t-1", topic: "port conflict", decision_message_id: "m-1", decided_by: "Matt", status: "resolved",
  }));
  const deps = {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [],
    listThreads: async () => [thread({ id: "t-1", topic: "port conflict" })],
    getThread: async () => ({
      thread: thread({ id: "t-1", topic: "port conflict" }), messages: [message({ id: "m-1", details: "ship it" })],
    }),
    listMessagesAfter: async () => ({ thread_id: "t-1", after: "x", messages: [] }),
    postMessage: async () => message(),
    markThreadRead: async () => {},
    decideThread,
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame, stdin } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("port conflict"));

  await press(stdin, "\x0b"); // Ctrl-K
  await waitForFrame(lastFrame, "Threads");
  await press(stdin, "\r"); // opens t-1
  await waitForFrame(lastFrame, "type a reply");

  await press(stdin, "\x12"); // Ctrl-R
  await waitForFrame(lastFrame, "ship it");
  expect(lastFrame() ?? "").toContain("y/n");

  await press(stdin, "y");
  await vi.waitFor(() => expect(decideThread).toHaveBeenCalledTimes(1));
  const [, threadId, messageId] = decideThread.mock.calls[0] as unknown as [unknown, string, string];
  expect(threadId).toBe("t-1");
  expect(messageId).toBe("m-1");

  await waitForFrame(lastFrame, "decided by Matt");
  expect(lastFrame() ?? "").not.toContain("type a reply");
});

// Ctrl-N, the two-field new-thread form, and startThread.

test("Ctrl-N calls onOpenNewThread", async () => {
  const onOpenNewThread = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenNewThread={onOpenNewThread}
    />
  );
  await press(stdin, "\x0e"); // Ctrl-N
  expect(onOpenNewThread).toHaveBeenCalledTimes(1);
});

// Same guard as Ctrl-K, not Ctrl-R's stricter one: starting a thread needs no active thread,
// so this only proves the modal/pending half.
test("Ctrl-N is a no-op while a modal is already open or a request is pending", async () => {
  const onOpenNewThread = vi.fn();
  const { stdin, rerender } = render(
    <RoomView
      state={state({ modal: "threadPicker" })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenNewThread={onOpenNewThread}
    />
  );
  await press(stdin, "\x0e");
  expect(onOpenNewThread).not.toHaveBeenCalled();

  rerender(
    <RoomView
      state={state({ pending: true, activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onOpenNewThread={onOpenNewThread}
    />
  );
  await press(stdin, "\x0e");
  expect(onOpenNewThread).not.toHaveBeenCalled();
});

// Unlike Ctrl-R, Ctrl-N needs no active thread: starting the first conversation is exactly
// what it's for.
test("Ctrl-N works with no active thread and no threads yet", async () => {
  const onOpenNewThread = vi.fn();
  const { stdin } = render(
    <RoomView state={state()} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onOpenNewThread={onOpenNewThread} />
  );
  await press(stdin, "\x0e");
  expect(onOpenNewThread).toHaveBeenCalledTimes(1);
});

test("with modal set to newThread, renders the two-field composer instead of the feed, reply composer, or thread list", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        modal: "newThread",
        activeThreadId: "t-1",
        threads: [thread({ id: "t-1", topic: "port conflict" })],
        messages: [message({ details: "should not be visible while the new-thread form is up" })],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("topic");
  expect(frame).toContain("what's this about");
  expect(frame).not.toContain("should not be visible");
  expect(frame).not.toContain("type a reply");
});

test("submitting the new-thread form calls onStartThread with the typed topic, body, and current intent", async () => {
  const onStartThread = vi.fn(async () => {});
  const { lastFrame, stdin } = render(
    <RoomView state={state({ modal: "newThread" })} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onStartThread={onStartThread} />
  );
  await press(stdin, "flaky CI");
  await waitForFrame(lastFrame, "flaky CI");
  await press(stdin, "\t"); // -> body field
  await press(stdin, "test_foo keeps failing");
  await waitForFrame(lastFrame, "test_foo keeps failing");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => {
    expect(onStartThread).toHaveBeenCalledWith("flaky CI", "test_foo keeps failing", "fyi");
  });
});

// Proves the real wiring, not just Composer's generic clamp mechanism (Composer.test.tsx
// covers that): typing past 200 characters submits the truncated value, not the full 250 typed.
test("the topic field in the live new-thread form caps at 200 characters, matching ThreadCreateRequest's own limit", async () => {
  const onStartThread = vi.fn(async () => {});
  const { lastFrame, stdin } = render(
    <RoomView state={state({ modal: "newThread" })} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onStartThread={onStartThread} />
  );
  const tooLongTopic = "x".repeat(250);
  stdin.write(tooLongTopic);
  // Not asserted via a contiguous "x".repeat(200) in the frame: Ink wraps a value this long
  // across lines, breaking up the literal run. The counter proves the clamp visually; the
  // onStartThread assertion below proves the underlying value.
  await waitForFrame(lastFrame, "(200/200)");
  await press(stdin, "\t"); // -> body field
  await press(stdin, "the body");
  await waitForFrame(lastFrame, "the body");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => {
    expect(onStartThread).toHaveBeenCalledWith("x".repeat(200), "the body", "fyi");
  });
});

// Same mounted Composer instance throughout; room.startThread never remounts it on a
// createThread failure either.
test("a failed start-thread (createThread itself fails) leaves both typed fields on screen with the error", async () => {
  const onStartThread = vi.fn(async () => {
    throw new Error("bad repo reference");
  });
  const activeState = state({ modal: "newThread" });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onStartThread={onStartThread} />
  );
  await press(stdin, "flaky CI");
  await waitForFrame(lastFrame, "flaky CI");
  await press(stdin, "\t");
  await press(stdin, "test_foo keeps failing");
  await waitForFrame(lastFrame, "test_foo keeps failing");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => expect(onStartThread).toHaveBeenCalledTimes(1));
  // A zero-delay tick, not a guess: same reasoning as the reply-failure tests above.
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "bad repo reference" }}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onStartThread={onStartThread}
    />
  );
  await waitForFrame(lastFrame, "bad repo reference");
  const frame = lastFrame() ?? "";
  expect(frame).toContain("flaky CI");
  expect(frame).toContain("test_foo keeps failing");
});

// Once createThread succeeds but postMessage fails, room.startThread's contract keeps the
// thread open anyway: modal stays "newThread" with the new thread already in state.threads,
// which is what this test's state simulates.
test("a failed start-thread (postMessage fails after createThread succeeded) keeps the form up with the error, and the new thread is already in state.threads", async () => {
  const onStartThread = vi.fn(async () => {
    throw new Error("A handoff cannot be sent to @all or @here. Name one agent.");
  });
  const activeState = state({
    modal: "newThread",
    activeThreadId: "t-new",
    threads: [thread({ id: "t-new", topic: "flaky CI" })],
  });
  const { lastFrame, stdin, rerender } = render(
    <RoomView state={activeState} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onStartThread={onStartThread} />
  );
  await press(stdin, "flaky CI");
  await waitForFrame(lastFrame, "flaky CI");
  await press(stdin, "\t");
  await press(stdin, "@all please look");
  await waitForFrame(lastFrame, "@all please look");
  stdin.write("\x13");
  await vi.waitFor(() => expect(onStartThread).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 0));

  rerender(
    <RoomView
      state={{ ...activeState, error: "A handoff cannot be sent to @all or @here. Name one agent." }}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onStartThread={onStartThread}
    />
  );
  await waitForFrame(lastFrame, "Name one agent.");
  expect(lastFrame() ?? "").toContain("@all please look");
});

test("Ctrl-N, typing a topic and body, and Ctrl-S starts a thread through a live App, reaching its feed and reply composer", async () => {
  const createThread = vi.fn(async () => thread({ id: "t-new", topic: "flaky CI" }));
  const postMessage = vi.fn(async () => message({ id: "m-1", thread_id: "t-new", details: "test_foo keeps failing" }));
  const markThreadRead = vi.fn(async () => {});
  const deps = {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [],
    listThreads: async () => [],
    getThread: async () => ({ thread: thread({ id: "t-new" }), messages: [] }),
    listMessagesAfter: async () => ({ thread_id: "t-new", after: "x", messages: [] }),
    postMessage,
    markThreadRead,
    decideThread: async () => thread(),
    createThread,
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame, stdin } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("No threads yet."));

  await press(stdin, "\x0e"); // Ctrl-N
  await waitForFrame(lastFrame, "what's this about");

  await press(stdin, "flaky CI");
  await waitForFrame(lastFrame, "flaky CI");
  await press(stdin, "\t");
  await press(stdin, "test_foo keeps failing");
  await waitForFrame(lastFrame, "test_foo keeps failing");
  stdin.write("\x13"); // Ctrl-S

  await vi.waitFor(() => expect(createThread).toHaveBeenCalledTimes(1));
  const [, createBody] = createThread.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
  expect(createBody).toEqual({ topic: "flaky CI", summary: "test_foo keeps failing" });

  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
  const [, postedThreadId, postBody] = postMessage.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
  expect(postedThreadId).toBe("t-new");
  expect(postBody).toEqual({ details: "test_foo keeps failing", intent: "fyi" });

  await waitForFrame(lastFrame, "test_foo keeps failing");
  await waitForFrame(lastFrame, "type a reply");
  expect(lastFrame() ?? "").not.toContain("what's this about");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-new", "m-1"));
});

// --- scrollback keys ------------------------------------------------------

const PAGE_UP = "\x1B[5~";
const PAGE_DOWN = "\x1B[6~";
const CTRL_B = "\x02";

function scrollableState() {
  return state({
    activeThreadId: "t-1",
    threads: [thread()],
    messages: Array.from({ length: 40 }, (_, index) =>
      message({ id: `m-${index}`, details: `message number ${index}` })
    ),
  });
}

test("PageUp scrolls the feed back through history", async () => {
  const onScrollUp = vi.fn();
  const { stdin } = render(
    <RoomView
      state={scrollableState()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onScrollUp={onScrollUp}
    />
  );
  await press(stdin, PAGE_UP);
  expect(onScrollUp).toHaveBeenCalledTimes(1);
});

// The page size has to come from how many messages actually fit, not a constant:
// a page that overshoots the visible window skips content the reader never saw.
test("PageUp scrolls by a page sized to what is actually on screen", async () => {
  const onScrollUp = vi.fn();
  const { stdin } = render(
    <RoomView
      state={scrollableState()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onScrollUp={onScrollUp}
    />
  );
  await press(stdin, PAGE_UP);
  const [count] = onScrollUp.mock.calls[0] as [number];
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(40);
});

test("PageDown scrolls the feed toward the newest message", async () => {
  const onScrollDown = vi.fn();
  const { stdin } = render(
    <RoomView
      state={scrollableState()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onScrollDown={onScrollDown}
    />
  );
  await press(stdin, PAGE_DOWN);
  expect(onScrollDown).toHaveBeenCalledTimes(1);
});

test("Ctrl-B jumps straight back to the newest message", async () => {
  const onScrollToBottom = vi.fn();
  const { stdin } = render(
    <RoomView
      state={scrollableState()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onScrollToBottom={onScrollToBottom}
    />
  );
  await press(stdin, CTRL_B);
  expect(onScrollToBottom).toHaveBeenCalledTimes(1);
});

// Ink's useInput has no listener exclusivity, so an unguarded scroll handler would
// still fire while a modal owns the screen and the feed is not even mounted.
test("scroll keys are ignored while a modal is open", async () => {
  const onScrollUp = vi.fn();
  const onScrollToBottom = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread()], modal: "threadPicker" })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onScrollUp={onScrollUp}
      onScrollToBottom={onScrollToBottom}
    />
  );
  await press(stdin, PAGE_UP);
  await press(stdin, CTRL_B);
  expect(onScrollUp).not.toHaveBeenCalled();
  expect(onScrollToBottom).not.toHaveBeenCalled();
});

test("the feed shows how far back it is scrolled", () => {
  const { lastFrame } = render(
    <RoomView
      state={scrollableState2()}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  expect(lastFrame() ?? "").toContain("5 newer");
});

function scrollableState2() {
  return state({
    activeThreadId: "t-1",
    threads: [thread()],
    scrollOffset: 5,
    messages: Array.from({ length: 40 }, (_, index) =>
      message({ id: `m-${index}`, details: `message number ${index}` })
    ),
  });
}

// --- jump to next unread --------------------------------------------------

const CTRL_U = "\x15";

test("Ctrl-U jumps to the next thread carrying unread messages", async () => {
  const onPickThread = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [
          thread({ id: "t-1", topic: "the one I am reading", message_count: 3 }),
          thread({ id: "t-2", topic: "quiet one", message_count: 2 }),
          thread({ id: "t-3", topic: "someone needs me", message_count: 6 }),
        ],
        readCounts: { "t-1": 3, "t-2": 2 },
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onPickThread={onPickThread}
    />
  );
  await press(stdin, CTRL_U);
  expect(onPickThread).toHaveBeenCalledWith("t-3");
});

test("Ctrl-U does nothing when every other thread is already read", async () => {
  const onPickThread = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [
          thread({ id: "t-1", topic: "the one I am reading", message_count: 3 }),
          thread({ id: "t-2", topic: "quiet one", message_count: 2 }),
        ],
        readCounts: { "t-1": 3, "t-2": 2 },
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onPickThread={onPickThread}
    />
  );
  await press(stdin, CTRL_U);
  expect(onPickThread).not.toHaveBeenCalled();
});

test("Ctrl-U is ignored while a modal is open", async () => {
  const onPickThread = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        modal: "threadPicker",
        activeThreadId: "t-1",
        threads: [
          thread({ id: "t-1", topic: "the one I am reading", message_count: 3 }),
          thread({ id: "t-2", topic: "someone needs me", message_count: 6 }),
        ],
        readCounts: { "t-1": 3 },
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onPickThread={onPickThread}
    />
  );
  await press(stdin, CTRL_U);
  expect(onPickThread).not.toHaveBeenCalled();
});

// With nothing open, Ctrl-U is the fastest path into whatever is waiting, so it has
// to work from the thread-list state too rather than only from inside a thread.
test("Ctrl-U opens the first unread thread when nothing is open yet", async () => {
  const onPickThread = vi.fn();
  const { stdin } = render(
    <RoomView
      state={state({
        activeThreadId: null,
        threads: [
          thread({ id: "t-1", topic: "quiet one", message_count: 0 }),
          thread({ id: "t-2", topic: "someone needs me", message_count: 4 }),
        ],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
      onPickThread={onPickThread}
    />
  );
  await press(stdin, CTRL_U);
  expect(onPickThread).toHaveBeenCalledWith("t-2");
});

// --- unresolved mentions --------------------------------------------------

test("names that reached nobody are called out after sending", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread()],
        messages: [message({ details: "@kestral spec is approved" })],
        unresolvedMentions: ["kestral"],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("kestral");
  // Says what happened, not just that something did. "reached nobody" is the
  // fact; a bare "unresolved" would leave the author guessing.
  expect(frame.toLowerCase()).toContain("reached nobody");
});

test("lists every name that reached nobody, not just the first", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread()],
        unresolvedMentions: ["kestral", "junipr"],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("kestral");
  expect(frame).toContain("junipr");
});

test("says nothing when every name landed", () => {
  const { lastFrame } = render(
    <RoomView
      state={state({
        activeThreadId: "t-1",
        threads: [thread()],
        unresolvedMentions: [],
      })}
      you="h-me"
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  expect((lastFrame() ?? "").toLowerCase()).not.toContain("reached nobody");
});
