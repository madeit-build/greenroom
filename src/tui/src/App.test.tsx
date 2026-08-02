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
    ...overrides,
  };
}

// Every RoomView test below that doesn't care about the reply flow itself
// still has to pass a well-typed onReply -- it is a required prop now that
// Task 11 wires a real one through from App.
const noopReply = async () => {};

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
  const { lastFrame } = render(<RoomView state={state()} you="h-me" onReply={noopReply} />);
  expect(lastFrame()).toContain("Greenroom");
});

test("with no active thread and no threads, shows the empty-threads fallback and not the feed or composer", () => {
  const { lastFrame } = render(<RoomView state={state()} you="h-me" onReply={noopReply} />);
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
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("the deploy queue is stuck"); // Feed rendered the message
  expect(frame).toContain("type a reply"); // Composer's placeholder, one field (reply)
  expect(frame).not.toContain("No threads yet.");
});

test("surfaces state.error regardless of which branch is active", () => {
  const withoutError = render(<RoomView state={state({ error: null })} you="h-me" onReply={noopReply} />);
  expect(withoutError.lastFrame() ?? "").not.toMatch(/could not/);

  const withError = render(
    <RoomView state={state({ error: "could not load messages for this thread" })} you="h-me" onReply={noopReply} />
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
    />
  );
  const frame = lastFrame() ?? "";
  const occurrences = frame.split("Name one agent.").length - 1;
  expect(occurrences).toBe(1);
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
    postMessage: async () => message(),
    connect: () => ({ close: () => {} }),
  } as never;

  const { lastFrame } = render(<App deps={deps} you="h-me" />);
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain("the actual room's thread");
  });
});

// Task 11: wiring the composer to a real reply, through RoomView (the
// live App still can't reach the activeThreadId-set branch -- see the
// comment above; Task 12 is what makes that reachable).

test("submitting a reply calls onReply with the typed details and current intent, and clears the draft on success", async () => {
  const onReply = vi.fn(async () => {});
  const { lastFrame, stdin } = render(
    <RoomView
      state={state({ activeThreadId: "t-1", threads: [thread({ id: "t-1" })] })}
      you="h-me"
      onReply={onReply}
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
    <RoomView state={activeState} you="h-me" onReply={onReply} />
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
    <RoomView state={activeState} you="h-me" onReply={onReply} />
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

  rerender(<RoomView state={{ ...activeState, error: "fetch failed" }} you="h-me" onReply={onReply} />);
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
    <RoomView state={activeState} you="h-me" onReply={onReply} />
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
