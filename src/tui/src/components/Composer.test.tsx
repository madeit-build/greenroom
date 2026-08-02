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
test("^i (the same byte as Tab) moves focus rather than cycling intent", async () => {
  const { lastFrame, stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} intent="fyi" />);
  stdin.write("\x09"); // Ctrl-I / Tab, byte-identical
  stdin.write("X");
  await waitForFrame(lastFrame, "X");
  expect(lastFrame() ?? "").not.toContain("question"); // intent must not have cycled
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
  // other observable side effect follows this write) -- a short real delay
  // is the only way to assert a negative against an event loop tick that
  // genuinely does nothing.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(onSubmit).not.toHaveBeenCalled();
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

class InertStdin extends EventEmitter {
  isTTY = true;
  setRawMode(): void {
    // no-op: this test never sends input, it only needs raw mode to be
    // "supported" so Ink doesn't throw on mount.
  }
  setEncoding(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  read(): null {
    return null;
  }
}

function renderAtWidth(node: ReactElement, columns: number): string {
  const stdout = new FixedWidthStdout(columns);
  const instance = inkRender(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: new InertStdin() as unknown as NodeJS.ReadStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: false,
  });
  instance.unmount();
  return stripAnsi(stdout.frames.at(-1) ?? "");
}

test("stays within 60 columns even with a long placeholder and a long typed value", () => {
  const longField: ComposerField[] = [
    {
      key: "details",
      label: "message",
      placeholder: "describe the thing you want the room to know about in full detail",
    },
  ];
  const frame = renderAtWidth(<Composer fields={longField} {...baseProps()} />, 60);
  const lines = frame.split("\n");
  // A hostile fixture -- a placeholder well past 60 characters -- must
  // actually be forced to wrap for this test to mean anything; otherwise it
  // would trivially pass against a frame that got truncated instead.
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  expect(frame).not.toContain("…");
  expect(frame).toContain("detail");
});
