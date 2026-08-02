import { EventEmitter } from "node:events";
import { render } from "ink-testing-library";
import { render as inkRender } from "ink";
import { expect, test, vi } from "vitest";
import type { ReactElement } from "react";
import type { MessageIntent } from "@greenroom/client";
import { Composer, type ComposerField } from "./Composer.js";

const ONE_FIELD: ComposerField[] = [{ key: "details", label: "message", placeholder: "say something" }];
const TWO_FIELDS: ComposerField[] = [
  { key: "topic", label: "topic", placeholder: "what is this about" },
  { key: "body", label: "body", placeholder: "the first message" },
];

function baseProps() {
  return {
    intent: "fyi" as MessageIntent,
    busy: false,
    error: null,
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
  };
}

// ink-testing-library's fake stdin/stdout are wired through React effects
// (useInput's mount effect calls setRawMode(true) and subscribes to Ink's
// internal input emitter) and the actual terminal redraw after a state
// update commits on a later tick of the event loop, not synchronously inside
// `stdin.write(...)`. Verified directly (see the report): a keypress's side
// effect (a state update, a mock callback) lands as soon as the write is
// issued, but the *rendered frame* reflecting it is not guaranteed to be
// there until the next tick, and Escape specifically waits on Ink's own ~20ms
// escape-disambiguation timer (parse-keypress.js's pendingInputFlushDelayMilliseconds)
// before it flushes as a literal Escape rather than the start of an arrow-key
// sequence. `vi.waitFor` absorbs both without hard-coding a sleep duration.
async function waitForFrame(lastFrame: () => string | undefined, needle: string): Promise<void> {
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain(needle);
  });
}

// Real terminal input arrives as separate event-loop turns -- a human cannot
// physically press two keys within the same synchronous microtask. Firing
// `stdin.write` calls back-to-back with no yield in between can outrun
// React's commit: a later write's `useInput` callback can still read the
// *pre-batch* `focusedIndex` closure (its functional-updater queue is
// correct once flushed, but a plain state read in between is not),
// producing a spurious "focus never moved" failure that has nothing to do
// with Composer's actual behaviour. Confirmed directly: the same sequence
// passes once each write is followed by a real event-loop tick, matching
// how keystrokes actually arrive one at a time. `press` is that tick.
async function press(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// Same helper as ConfirmDecision.test.tsx's own (see its comment there for
// the full rationale): a bare `setTimeout(resolve, 50)` used below to assert
// a negative ("this key was swallowed") is a duration-based wait the plan
// forbids, and worse than merely flaky here -- on a loaded machine the
// assertion can pass having never given Composer's own event handler a
// chance to run at all, which would make it prove nothing about whether the
// keypress was actually swallowed versus simply not yet processed. Repeated
// zero-delay ticks return control to the event loop the same number of times
// either way, but scale with however long the machine actually needs instead
// of gambling on a fixed duration.
async function settleEventLoop(ticks = 40): Promise<void> {
  for (let tick = 0; tick < ticks; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test("typing appends to the focused field", async () => {
  const { lastFrame, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} />);
  stdin.write("hello");
  await waitForFrame(lastFrame, "hello");
});

test("Tab moves focus to the next field and wraps at the end", async () => {
  const { lastFrame, stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} />);
  await press(stdin, "A"); // lands in the first field (focused by default)
  await press(stdin, "\t"); // -> second field
  await press(stdin, "B");
  await press(stdin, "\t"); // wraps back to the first field
  await press(stdin, "C");
  await waitForFrame(lastFrame, "AC");
  const frame = lastFrame() ?? "";
  expect(frame).toContain("B");
  expect(frame).not.toContain("ABC");
});

// The brief specifies Ctrl-I for this, but Ctrl-I and Tab are the same byte
// (0x09) on the wire -- there is no separate sequence a terminal can send for
// one versus the other, confirmed directly against Ink's own parseKeypress
// (both produce `{ name: 'tab', ctrl: false }`; see the report). Ctrl-T is
// the substitute binding; it produces a distinct `{ name: 't', ctrl: true }`.
test("^t cycles intent fyi -> question -> handoff -> fyi", async () => {
  const { lastFrame, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} intent="fyi" />);
  expect(lastFrame()).toContain("fyi");
  stdin.write("\x14"); // Ctrl-T
  await waitForFrame(lastFrame, "question");
  stdin.write("\x14");
  await waitForFrame(lastFrame, "handoff");
  stdin.write("\x14");
  await waitForFrame(lastFrame, "fyi");
});

// Documents the collision itself, not just asserts around it: feeding Ink's
// real parser confirms Ctrl-I is indistinguishable from Tab (see the
// deviation note in Composer.tsx and the test above), so pressing it must do
// exactly what Tab does -- move focus -- rather than silently doing nothing,
// crashing, or (worse) cycling intent by accident.
//
// Fix round 1: the first version of this test wrote \x09 and "X" back to
// back with no tick between them -- exactly the same-batch staleness the
// `press()` helper above exists to avoid. Because the typed "X" is appended
// via a plain read of `focusedIndex` (not a functional updater), it landed
// wherever focus already was *before* the batch resolved, so `toContain("X")`
// passed whether or not Ctrl-I actually moved focus. A regression that
// turned Ctrl-I into a complete no-op would have shipped this test green.
// Fixed by giving the tab its own tick (via `press`) before typing, and by
// asserting *where* "X" landed -- the second field, not the first -- instead
// of only that "X" appears somewhere in the frame.
test("^i (the same byte as Tab) moves focus rather than cycling intent", async () => {
  const { lastFrame, stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} intent="fyi" />);
  await press(stdin, "\x09"); // Ctrl-I / Tab, byte-identical
  await press(stdin, "X");
  const frame = lastFrame() ?? "";
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  const bodyLine = frame.split("\n").find((line) => line.includes("body")) ?? "";
  expect(bodyLine).toContain("X"); // focus moved to the second field...
  expect(topicLine).not.toContain("X"); // ...not left behind in the first
  expect(frame).not.toContain("question"); // intent must not have cycled
});

// Task 12's resolution to the Tab-vs-thread-overlay collision: RoomView (not
// Composer) owns a global Ctrl-K handler that opens ThreadOverlay, precisely
// because Composer already ignores any ctrl chord it doesn't recognise (the
// `if (key.return || key.ctrl || key.meta) return;` catch-all above). This
// pins that down directly, at whatever field count -- Task 14's two-field
// new-thread form needs no change to Composer.tsx at all: Ctrl-K neither
// types into a field, moves focus, nor submits, regardless of arity.
test("Ctrl-K is silently ignored -- it neither types, moves focus, nor submits, at any field count", async () => {
  const onSubmit = vi.fn();
  const { lastFrame, stdin } = render(
    <Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} intent="fyi" />
  );
  await press(stdin, "\x0b"); // Ctrl-K
  await press(stdin, "X");
  const frame = lastFrame() ?? "";
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  expect(topicLine).toContain("X"); // focus never left the first field
  expect(frame).not.toContain("question"); // intent untouched
  expect(onSubmit).not.toHaveBeenCalled();
});

test("^s calls onSubmit with every field value keyed by field.key and the current intent", async () => {
  const onSubmit = vi.fn();
  const { stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} intent="fyi" />);
  await press(stdin, "port conflict");
  await press(stdin, "\t");
  await press(stdin, "someone please look");
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => {
    expect(onSubmit).toHaveBeenCalledWith({ topic: "port conflict", body: "someone please look" }, "fyi");
  });
});

test("^s with the last field empty does not submit", async () => {
  const onSubmit = vi.fn();
  const { stdin, lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} />);
  await press(stdin, "port conflict"); // topic filled
  await press(stdin, "\t"); // move to body, left empty
  stdin.write("\x13"); // Ctrl-S
  // Give the (correctly) swallowed submit a real chance to have fired before
  // asserting its absence -- waiting on a positive, unrelated side effect of
  // the same write batch first, rather than a bare unconditional sleep.
  await waitForFrame(lastFrame, "port conflict");
  expect(onSubmit).not.toHaveBeenCalled();
});

// The same rule applies to every field, not only the last one -- Task 14
// passes a topic and a body, and an empty topic must block submission just
// as much as an empty body does.
test("^s with a non-last field empty also does not submit", async () => {
  const onSubmit = vi.fn();
  const { stdin, lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} />);
  await press(stdin, "\t"); // topic left empty, move to body
  await press(stdin, "someone please look");
  stdin.write("\x13"); // Ctrl-S
  await waitForFrame(lastFrame, "someone please look");
  expect(onSubmit).not.toHaveBeenCalled();
});

test("Esc calls onCancel", async () => {
  const onCancel = vi.fn();
  const { stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} onCancel={onCancel} />);
  stdin.write("\x1b");
  await vi.waitFor(() => {
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

test("busy renders a pending marker and swallows ^s", async () => {
  const onSubmit = vi.fn();
  const { lastFrame, stdin } = render(
    <Composer fields={ONE_FIELD} {...baseProps()} onSubmit={onSubmit} busy />
  );
  const frame = lastFrame() ?? "";
  expect(frame.toLowerCase()).toMatch(/sending|pending/);
  stdin.write("\x13"); // Ctrl-S
  // There is nothing else to wait on here (busy locks the whole form, so no
  // other observable side effect follows this write) -- settleEventLoop
  // gives the (correctly) swallowed keypress every chance to have been
  // processed before asserting its absence, without hardcoding a duration.
  await settleEventLoop();
  expect(onSubmit).not.toHaveBeenCalled();
});

// Task 11's busy ruling, locked in with a regression test: while a reply is
// actually in flight (real network latency, not a local-only UI flag),
// Escape is swallowed along with everything else -- kept from Task 10's
// original wide lockout rather than loosened. There is no cancel/abort on
// the request this is wired to (App.tsx's handleSubmit), so letting Escape
// "work" mid-flight would only hide the composer while the send it looked
// like it cancelled might still land: an undefined "did it cancel or did it
// send" state that a human can't tell apart from the outside. A brief,
// bounded lockout for the span of one local round trip is the better
// tradeoff. Once busy is false, Escape has an unambiguous, real meaning
// again (see App.test.tsx's "Escape (when not busy) discards the draft").
test("busy also swallows Escape (no cancel while a send is in flight)", async () => {
  const onCancel = vi.fn();
  const { lastFrame, stdin } = render(
    <Composer fields={ONE_FIELD} {...baseProps()} onCancel={onCancel} busy />
  );
  const frame = lastFrame() ?? "";
  expect(frame.toLowerCase()).toMatch(/sending|pending/);
  stdin.write("\x1b"); // Escape
  // Same rationale as the Ctrl-S case above: busy locks the whole form, so
  // there is no other observable side effect to wait on besides letting the
  // event loop settle before asserting the negative.
  await settleEventLoop();
  expect(onCancel).not.toHaveBeenCalled();
});

test("error renders and the typed values survive", async () => {
  const { lastFrame, rerender, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} error={null} />);
  stdin.write("draft that should not vanish");
  await waitForFrame(lastFrame, "draft that should not vanish");
  rerender(<Composer fields={ONE_FIELD} {...baseProps()} error="could not reach the server" />);
  await waitForFrame(lastFrame, "could not reach the server");
  expect(lastFrame() ?? "").toContain("draft that should not vanish");
});

// The Task 15 guarantee this whole task exists to pin down: a two-field
// composer is not "the one-field composer plus a rewrite", it is the same
// component instantiated with more fields.
test("rendering with two fields shows both, focused on the first", () => {
  const { lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("topic");
  expect(frame).toContain("body");
  expect(frame).toContain("what is this about"); // first field's placeholder, unfocused text still shown
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  const bodyLine = frame.split("\n").find((line) => line.includes("body")) ?? "";
  // Whatever the focus indicator is, it must actually distinguish the two
  // rows -- not just be present on both or absent from both.
  expect(topicLine).not.toBe(bodyLine);
});

// Fix round 1: `maxLength` is a general field property (any field can
// declare one), not a topic-specific branch -- these tests exercise it
// through a field named "topic" only because that happens to be Task 14's
// own motivating case (ThreadCreateRequest's 200-char server cap), not
// because the mechanism itself knows the field's name or position.
const LIMITED_FIELD: ComposerField[] = [
  { key: "topic", label: "topic", placeholder: "what is this about", maxLength: 10 },
];

test("a field with maxLength clamps further typing once the cap is reached, rather than rejecting the keystroke", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  await press(stdin, "0123456789"); // exactly 10 -- fills the cap
  await waitForFrame(lastFrame, "0123456789");
  await press(stdin, "X"); // the 11th character
  // Give the (correctly) dropped keystroke a real chance to have landed
  // before asserting its absence -- same "wait on an unrelated positive
  // signal first" pattern the empty-field submit-block tests above use,
  // since there is no other observable side effect a dropped character
  // produces.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(lastFrame() ?? "").not.toContain("X");
  expect(lastFrame() ?? "").toContain("0123456789");
});

test("a single write that crosses maxLength in one event keeps only what fits, not the whole write or none of it", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  stdin.write("0123456789ABCDE"); // 15 characters in one event, cap is 10
  await waitForFrame(lastFrame, "0123456789");
  expect(lastFrame() ?? "").not.toContain("A");
});

test("backspace past a clamped value still works normally", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  await press(stdin, "0123456789ABCDE"); // clamped to "0123456789"
  await waitForFrame(lastFrame, "0123456789");
  await press(stdin, "\x7f"); // backspace
  await waitForFrame(lastFrame, "012345678");
  expect(lastFrame() ?? "").not.toContain("0123456789");
});

test("a field with maxLength shows a running count; a field without one shows none", () => {
  const { lastFrame } = render(<Composer fields={[...LIMITED_FIELD, ...ONE_FIELD]} {...baseProps()} />);
  const frame = lastFrame() ?? "";
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  const messageLine = frame.split("\n").find((line) => line.includes("message")) ?? "";
  expect(topicLine).toContain("(0/10)");
  expect(messageLine).not.toMatch(/\(\d+\/\d+\)/);
});

// ^s's own gate (allFieldsFilled) is unaffected by maxLength -- a clamped,
// non-empty value still submits normally. This is the actual guarantee Task
// 14's fix round asked for: a 422 from a too-long topic is now impossible
// because the value itself can never get that long, not because submission
// is additionally blocked on top of clamping.
test("^s still submits a field at its maxLength normally", async () => {
  const onSubmit = vi.fn();
  const { stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} onSubmit={onSubmit} intent="fyi" />);
  await press(stdin, "0123456789ABCDE"); // clamped to "0123456789"
  stdin.write("\x13"); // Ctrl-S
  await vi.waitFor(() => {
    expect(onSubmit).toHaveBeenCalledWith({ topic: "0123456789" }, "fyi");
  });
});

test("backspace removes the last character typed into the focused field", async () => {
  const { lastFrame, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} />);
  stdin.write("hellx");
  stdin.write("\x7f"); // backspace
  stdin.write("o");
  await waitForFrame(lastFrame, "hello");
  expect(lastFrame() ?? "").not.toContain("hellx");
});

// Not from the brief -- following Feed.test.tsx's own precedent: ink-testing
// -library's `render` hardcodes a 100-column fake stdout with no override, so
// a width-constrained assertion has to go through Ink's own `render()`
// against a stdout that reports the width we actually want. Composer also
// calls `useInput`, unlike Feed/Header, so this fake stdin has to support
// raw mode (isTTY + a no-op setRawMode) or Ink throws instead of rendering.
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

class FixedWidthStdout extends EventEmitter {
  columns: number;
  frames: string[] = [];
  constructor(columns: number) {
    super();
    this.columns = columns;
  }
  write = (frame: string): boolean => {
    this.frames.push(frame);
    return true;
  };
}

// Unlike InertStdin's ancestor (which never sent input), this has to be a
// real, writable fake -- fix round 1 caught that the original version of
// this test was named for "a long placeholder and a long typed value" but
// only ever rendered the placeholder path, since nothing was ever typed
// through a stdin the static helper didn't expose. Modeled on
// ink-testing-library's own internal Stdin fake (write -> emit 'readable'
// then 'data', read -> hand back and clear the buffered chunk).
class WritableStdin extends EventEmitter {
  isTTY = true;
  private buffered: string | null = null;
  setRawMode(): void {}
  setEncoding(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  write(data: string): void {
    this.buffered = data;
    this.emit("readable");
    this.emit("data", data);
  }
  read(): string | null {
    const chunk = this.buffered;
    this.buffered = null;
    return chunk;
  }
}

// `interactive: false` writes exactly one final frame, at unmount, rather
// than a stream of cursor-movement redraws (see Header.test.tsx) -- so
// capturing a frame that reflects typed input means typing first, letting
// the resulting state update actually commit, and only then unmounting.
function renderAtWidth(node: ReactElement, columns: number): { stdin: WritableStdin; unmountAndGetFrame(): string } {
  const stdout = new FixedWidthStdout(columns);
  const stdin = new WritableStdin();
  const instance = inkRender(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: false,
  });
  return {
    stdin,
    unmountAndGetFrame: () => {
      instance.unmount();
      return stripAnsi(stdout.frames.at(-1) ?? "");
    },
  };
}

function assertWrapsWithin60Columns(frame: string): void {
  const lines = frame.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  expect(frame).not.toContain("…");
}

test("stays within 60 columns even with a long placeholder and a long typed value", async () => {
  const longField: ComposerField[] = [
    {
      key: "details",
      label: "message",
      placeholder: "describe the thing you want the room to know about in full detail",
    },
  ];

  // The placeholder path -- a hostile fixture (well past 60 characters) that
  // must actually be forced to wrap for this half of the test to mean
  // anything; otherwise it would trivially pass against a frame that got
  // truncated instead.
  const placeholder = renderAtWidth(<Composer fields={longField} {...baseProps()} />, 60);
  const placeholderFrame = placeholder.unmountAndGetFrame();
  assertWrapsWithin60Columns(placeholderFrame);
  expect(placeholderFrame).toContain("detail");

  // The typed-value path -- the test's own name promises this is covered
  // too, and it wasn't: nothing was ever typed into the field before this
  // fix. Same fixture Feed.test.tsx uses for its own 60-column wrap test, so
  // both components are held to the same hostile input.
  const longValue =
    "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon so someone please pick it up";
  const typed = renderAtWidth(<Composer fields={longField} {...baseProps()} />, 60);
  typed.stdin.write(longValue);
  await settleEventLoop(); // let the resulting state update commit before unmount takes its one frame
  const typedFrame = typed.unmountAndGetFrame();
  assertWrapsWithin60Columns(typedFrame);
  // Checked word-by-word, not as one phrase: a legitimate wrap boundary can
  // fall between any two of these words, same as Feed.test.tsx's version of
  // this check.
  expect(typedFrame).toContain("pipeline");
  expect(typedFrame).toContain("afternoon");
  expect(typedFrame).toContain("pick");
  expect(typedFrame).toContain("it up");
});
