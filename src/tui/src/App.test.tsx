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
    ...overrides,
  };
}

// Every RoomView test below that doesn't care about the reply flow itself
// still has to pass a well-typed onReply -- it is a required prop now that
// Task 11 wires a real one through from App.
const noopReply = async () => {};

// Same rationale, for the thread-switching and decide callbacks Task 12/13
// add: every RoomView test that doesn't exercise Ctrl-K/Ctrl-R still needs
// *some* well-typed callback wired up, since RoomView's own useInput is
// mounted unconditionally now, regardless of which branch is on screen.
const noopThreadCallbacks = {
  onPickThread: () => {},
  onOpenOverlay: () => {},
  onOpenConfirmDecision: () => {},
  onOpenNewThread: () => {},
  onDismissModal: () => {},
  onDecideWithLatest: async () => {},
  onStartThread: async () => {},
};

async function waitForFrame(lastFrame: () => string | undefined, needle: string): Promise<void> {
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain(needle);
  });
}

// Same rationale as Composer.test.tsx's own `press` helper: real keystrokes
// arrive as separate event-loop turns, and firing writes back-to-back with
// no yield between them can outrun a state update mid-batch.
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
      onReply={noopReply}
      {...noopThreadCallbacks}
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
      onReply={noopReply}
      {...noopThreadCallbacks}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("the deploy queue is stuck"); // Feed rendered the message
  expect(frame).toContain("type a reply"); // Composer's placeholder, one field (reply)
  expect(frame).not.toContain("No threads yet.");
});

// Task 12's honest answer to "renders over the feed, not beside it": Ink has
// no z-index, so this is a swap, not a stack. With modal set to
// "threadPicker", neither Feed's message nor Composer's placeholder is
// mounted at all, even though activeThreadId and messages are both set --
// proving the overlay branch really does win outright rather than merely
// being drawn in front.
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
  expect(frame).toContain("port conflict"); // the thread's topic, via the overlay's own list
  expect(frame).not.toContain("should not be visible"); // Feed's message, not mounted
  expect(frame).not.toContain("type a reply"); // Composer, not mounted
});

// The Ctrl-K fix itself, exercised at the wiring level: RoomView's own
// useInput calls onOpenOverlay, unguarded by which branch happens to be on
// screen (this state has no active thread at all, only the plain
// informational list -- Ctrl-K has to work there too, since picking your
// very first thread is exactly what the overlay is for).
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

// Guards against a mash: Ctrl-K must not re-fire onOpenOverlay while the
// overlay is already up, and must not fire at all while a reply is mid-
// flight (state.pending) -- the same "busy locks everything" rule Composer
// already applies to itself.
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

// With an active thread, state.error renders once, inside the Composer
// (right next to whatever draft it applies to) -- not duplicated at the
// bottom banner used for the no-composer-on-screen branches above.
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

// The one test that goes through the real `App`, not `RoomView` directly --
// confirming the Room lifecycle wiring (createRoom, subscribe, the async
// presence/threads/identities loads) still lands the right state on screen.
// This one only needs the no-active-thread branch; the next test drives the
// same live App all the way into the activeThreadId-set branch.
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

// Task 12 is what first makes this reachable through a *live* App (every
// test above drives RoomView directly, handed a RoomState with
// activeThreadId already set) -- Ctrl-K opens the overlay, Enter picks the
// only thread on the list, and that has to actually flow through
// room.openThread -> a real fetch -> RoomState -> back out to Feed+Composer
// on screen, not just through callbacks asserted in isolation.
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

// Task 11: wiring the composer to a real reply, through RoomView.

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
  // Success clears the draft (Composer remounts) -- the placeholder is back,
  // the typed text is gone.
  await waitForFrame(lastFrame, "type a reply");
  expect(lastFrame() ?? "").not.toContain("the deploy queue is stuck");
});

// The "draft is sacred" guarantee, exercised through the real submit path
// (typed text -> Ctrl-S -> a rejected onReply), not just asserted about
// Composer's own internal state in isolation. Mirrors how App actually
// drives this: onReply rejects (room.reply() already put the reason on
// state.error before rethrowing), and the caller re-renders RoomView with
// that updated state -- exactly what App's subscription to room does.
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
  // Let handleSubmit's own .then()/.catch() continuation on this same
  // onReply call actually run before asserting what it left behind --
  // vi.waitFor above only proves onReply was *called*, not that its
  // rejection has been handled yet. A zero-delay setTimeout (same tick
  // press() above uses) is not "best-effort": onReply is a plain async
  // throw with no timers or I/O of its own, so its .then()/.catch() chain
  // is ordinary microtask work, and a macrotask tick is spec-guaranteed to
  // run only after every pending microtask has drained. No duration is
  // being guessed at here.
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
  // The draft that triggered the 422 is still right there, untouched.
  expect(lastFrame() ?? "").toContain("@all please take a look");
});

// Same guarantee again, for a network throw rather than either of the two
// named refusals -- the brief calls this out explicitly as a path that must
// also leave the draft recoverable, not just the 422/409 cases.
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
  // Let handleSubmit's own .then()/.catch() continuation on this same
  // onReply call actually run before asserting what it left behind --
  // vi.waitFor above only proves onReply was *called*, not that its
  // rejection has been handled yet. A zero-delay setTimeout (same tick
  // press() above uses) is not "best-effort": onReply is a plain async
  // throw with no timers or I/O of its own, so its .then()/.catch() chain
  // is ordinary microtask work, and a macrotask tick is spec-guaranteed to
  // run only after every pending microtask has drained. No duration is
  // being guessed at here.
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

// Fix round 1: the dispatch asked for the 409 case to be verified through
// this same real keyboard path, not assumed to be covered by the 422 and
// network-throw cases above just because room.ts's own unit tests already
// exercise 409 -- 409 is arguably the refusal most likely to surprise a
// human, since the thread was open and accepting replies right up until the
// moment they hit send.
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
  // Let handleSubmit's own .then()/.catch() continuation on this same
  // onReply call actually run before asserting what it left behind --
  // vi.waitFor above only proves onReply was *called*, not that its
  // rejection has been handled yet. A zero-delay setTimeout (same tick
  // press() above uses) is not "best-effort": onReply is a plain async
  // throw with no timers or I/O of its own, so its .then()/.catch() chain
  // is ordinary microtask work, and a macrotask tick is spec-guaranteed to
  // run only after every pending microtask has drained. No duration is
  // being guessed at here.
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

// Escape's ruling, at the wiring level (Composer.test.tsx covers the
// swallow-while-busy behaviour itself): once a send is NOT in flight,
// Escape has a real, unambiguous meaning here -- discard the draft.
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

// Task 13: Ctrl-R, ConfirmDecision, and the decided banner.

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

// A decided thread has nothing left to decide -- pressing Ctrl-R again would
// only reach the server for a 409 the human already knows about (they just
// saw the banner). Blocked at the same guard as "modal already open"/
// "pending", not by ConfirmDecision itself refusing to render.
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

// With modal set to confirmDecision, RoomView quotes state.messages.at(-1)
// -- the newest message in the store, read fresh rather than snapshotted --
// and resolves its author through the same displayNameFor roster lookup
// Feed/Header already use, not the raw handle.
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
  expect(frame).not.toContain("type a reply"); // Composer not mounted
  expect(frame).not.toContain("first"); // the older message, not quoted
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

// Requirement 5, exercised through the real confirm path (typed 'y' ->
// a rejected onDecideWithLatest), mirroring how the 422/409/network-throw
// reply tests above drive App's actual continuation rather than asserting
// about room.ts's state in isolation. onDecideWithLatest rejecting leaves
// state.modal untouched (room.ts's own contract) -- this asserts the prompt
// really does stay mounted with the error next to it, not just that the
// promise settled.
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
  // Let handleConfirmDecision's own .catch() continuation on this same call
  // actually run before rerendering with the failure's state -- same
  // zero-delay-tick reasoning as the reply failure tests above (ordinary
  // microtask work, no timers or I/O of its own).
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
  expect(frame).toContain('decide with'); // the prompt itself, still there
});

// Requirement 4: once a thread is decided, Composer is replaced by a banner
// -- nothing invites typing into a thread the human (or someone else) just
// closed, and there is no need to wait for a 409 to find that out.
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

// The other half of requirement 3's honesty: if the decision message itself
// isn't in state.messages (this client never fetched it -- see
// decidedBannerText's own comment in App.tsx), the banner still renders
// something true rather than crashing or showing an empty quote.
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

// The full round trip through a live App: Ctrl-R opens the prompt quoting
// the one message already in the feed, 'y' calls the real decideThread, and
// the thread coming back with decision_message_id set swaps the composer
// for the decided banner -- the same "actually reachable through keyboard
// navigation" bar Task 12's own live Ctrl-K/Enter test sets.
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

// Task 14: Ctrl-N, the two-field new-thread form, and startThread.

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

// Same "nothing already open, nothing already in flight" guard Ctrl-K uses
// (not Ctrl-R's stricter one) -- unlike deciding, starting a thread needs no
// active thread at all, so this only has to prove the modal/pending half of
// the guard.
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

// Unlike Ctrl-R, Ctrl-N works with zero threads open at all -- starting the
// very first conversation is exactly the case this exists for.
test("Ctrl-N works with no active thread and no threads yet", async () => {
  const onOpenNewThread = vi.fn();
  const { stdin } = render(
    <RoomView state={state()} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onOpenNewThread={onOpenNewThread} />
  );
  await press(stdin, "\x0e");
  expect(onOpenNewThread).toHaveBeenCalledTimes(1);
});

// The same "modal replaces, does not stack" proof Task 12/13 already ran for
// ThreadOverlay/ConfirmDecision, applied to the third modal: with an active
// thread AND messages already in state, neither the feed nor the reply
// composer is mounted while modal is "newThread" -- the two-field form wins
// outright.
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
  expect(frame).not.toContain("should not be visible"); // Feed's message, not mounted
  expect(frame).not.toContain("type a reply"); // the reply composer, not mounted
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

// Fix round 1: proves the real wiring, not just the generic Composer
// mechanism (Composer.test.tsx covers that) -- App.tsx's own NEW_THREAD_FIELDS
// gives `topic` a maxLength of 200, ThreadCreateRequest.topic's own
// server-side cap, so a topic long enough to have 422'd before this fix now
// simply cannot be typed, and what's submitted is the truncated 200
// characters, not the full 250 typed.
test("the topic field in the live new-thread form caps at 200 characters, matching ThreadCreateRequest's own limit", async () => {
  const onStartThread = vi.fn(async () => {});
  const { lastFrame, stdin } = render(
    <RoomView state={state({ modal: "newThread" })} you="h-me" onReply={noopReply} {...noopThreadCallbacks} onStartThread={onStartThread} />
  );
  const tooLongTopic = "x".repeat(250);
  stdin.write(tooLongTopic);
  // Not asserted via a contiguous "x".repeat(200) in the rendered frame --
  // Ink wraps a value this long across several lines at the fake stdout's
  // own column width, breaking up any single long run of the literal
  // string. The counter is what actually proves the clamp visually; the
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

// The "never a lost draft" guarantee for the createThread-fails half of the
// two-call problem: both typed fields survive, exactly like a failed reply's
// single field does, because this is still the same mounted Composer
// instance -- room.startThread never remounts it on this path either.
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
  // Same zero-delay-tick reasoning as the reply-failure tests above: onStartThread
  // is a plain async throw with no timers of its own, so its .catch()
  // continuation is ordinary microtask work.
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

// The other half of the two-call problem: once createThread succeeds,
// room.startThread's own contract is "opened anyway" even if postMessage then
// fails -- exercised here at the wiring level by simulating exactly that
// post-open state (modal already flipped away from "newThread" is NOT what
// happens on this failure -- see room.startThread's own comment -- so this
// state keeps modal "newThread" with the thread now present in state.threads,
// matching what room.ts actually produces).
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
  expect(lastFrame() ?? "").toContain("@all please look"); // the draft that failed to post, still there
});

// The full round trip through a live App, matching the bar Task 12/13's own
// live tests set: ^n opens the form, typing a topic and a body and hitting
// ^s actually creates the thread and posts to it through real (fake) deps,
// and the app lands on the new thread's own feed and reply composer.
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

  await waitForFrame(lastFrame, "test_foo keeps failing"); // now rendered by Feed, not the composer
  await waitForFrame(lastFrame, "type a reply"); // the reply composer, one field
  expect(lastFrame() ?? "").not.toContain("what's this about");
  await vi.waitFor(() => expect(markThreadRead).toHaveBeenCalledWith(expect.anything(), "t-new", "m-1"));
});
