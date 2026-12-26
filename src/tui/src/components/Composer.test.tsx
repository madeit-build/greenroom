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

// A keypress's rendered frame is not guaranteed to reflect it until the next
// event-loop tick, and Escape additionally waits on Ink's own ~20ms
// escape-disambiguation timer. `vi.waitFor` absorbs both without hard-coding
// a sleep duration.
async function waitForFrame(lastFrame: () => string | undefined, needle: string): Promise<void> {
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain(needle);
  });
}

// Firing `stdin.write` calls back-to-back with no yield can outrun React's
// commit and read a stale `focusedIndex`, producing a spurious "focus never
// moved" failure unrelated to Composer's actual behavior. `press` gives each
// write its own event-loop tick, matching how real keystrokes arrive.
async function press(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// A fixed-duration sleep can pass a "key was swallowed" assertion without
// ever giving the event handler a chance to run. Repeated zero-delay ticks
// scale with however long the machine actually needs instead.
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
  await press(stdin, "A");
  await press(stdin, "\t");
  await press(stdin, "B");
  await press(stdin, "\t");
  await press(stdin, "C");
  await waitForFrame(lastFrame, "AC");
  const frame = lastFrame() ?? "";
  expect(frame).toContain("B");
  expect(frame).not.toContain("ABC");
});

// Ctrl-I and Tab are the same byte (0x09) on the wire, so Ctrl-T is the
// substitute binding for cycling intent; it produces a distinct sequence.
test("^t cycles intent fyi -> question -> answer -> handoff -> fyi", async () => {
  const { lastFrame, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} intent="fyi" />);
  expect(lastFrame()).toContain("fyi");
  stdin.write("\x14"); // Ctrl-T
  await waitForFrame(lastFrame, "question");
  stdin.write("\x14");
  await waitForFrame(lastFrame, "answer");
  stdin.write("\x14");
  await waitForFrame(lastFrame, "handoff");
  stdin.write("\x14");
  await waitForFrame(lastFrame, "fyi");
});

// Asserts where "X" landed (the second field, not the first), not just that
// it appears in the frame, so a regression that turns Ctrl-I into a no-op is
// actually caught.
test("^i (the same byte as Tab) moves focus rather than cycling intent", async () => {
  const { lastFrame, stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} intent="fyi" />);
  await press(stdin, "\x09");
  await press(stdin, "X");
  const frame = lastFrame() ?? "";
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  const bodyLine = frame.split("\n").find((line) => line.includes("body")) ?? "";
  expect(bodyLine).toContain("X");
  expect(topicLine).not.toContain("X");
  expect(frame).not.toContain("question");
});

// RoomView, not Composer, owns the global Ctrl-K handler that opens
// ThreadOverlay; Composer only needs to ignore any ctrl chord it doesn't
// recognize.
test("Ctrl-K is silently ignored -- it neither types, moves focus, nor submits, at any field count", async () => {
  const onSubmit = vi.fn();
  const { lastFrame, stdin } = render(
    <Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} intent="fyi" />
  );
  await press(stdin, "\x0b");
  await press(stdin, "X");
  const frame = lastFrame() ?? "";
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  expect(topicLine).toContain("X");
  expect(frame).not.toContain("question");
  expect(onSubmit).not.toHaveBeenCalled();
});

test("^s calls onSubmit with every field value keyed by field.key and the current intent", async () => {
  const onSubmit = vi.fn();
  const { stdin } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} intent="fyi" />);
  await press(stdin, "port conflict");
  await press(stdin, "\t");
  await press(stdin, "someone please look");
  stdin.write("\x13");
  await vi.waitFor(() => {
    expect(onSubmit).toHaveBeenCalledWith({ topic: "port conflict", body: "someone please look" }, "fyi");
  });
});

test("^s with the last field empty does not submit", async () => {
  const onSubmit = vi.fn();
  const { stdin, lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} />);
  await press(stdin, "port conflict");
  await press(stdin, "\t");
  stdin.write("\x13");
  await waitForFrame(lastFrame, "port conflict");
  expect(onSubmit).not.toHaveBeenCalled();
});

test("^s with a non-last field empty also does not submit", async () => {
  const onSubmit = vi.fn();
  const { stdin, lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} onSubmit={onSubmit} />);
  await press(stdin, "\t");
  await press(stdin, "someone please look");
  stdin.write("\x13");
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
  stdin.write("\x13");
  await settleEventLoop();
  expect(onSubmit).not.toHaveBeenCalled();
});

// There is no cancel/abort on the in-flight request, so letting Escape "work"
// mid-send would hide the composer while the send might still land.
test("busy also swallows Escape (no cancel while a send is in flight)", async () => {
  const onCancel = vi.fn();
  const { lastFrame, stdin } = render(
    <Composer fields={ONE_FIELD} {...baseProps()} onCancel={onCancel} busy />
  );
  const frame = lastFrame() ?? "";
  expect(frame.toLowerCase()).toMatch(/sending|pending/);
  stdin.write("\x1b");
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

test("rendering with two fields shows both, focused on the first", () => {
  const { lastFrame } = render(<Composer fields={TWO_FIELDS} {...baseProps()} />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("topic");
  expect(frame).toContain("body");
  expect(frame).toContain("what is this about");
  const topicLine = frame.split("\n").find((line) => line.includes("topic")) ?? "";
  const bodyLine = frame.split("\n").find((line) => line.includes("body")) ?? "";
  // The focus indicator must actually distinguish the two rows, not just be
  // present on both or absent from both.
  expect(topicLine).not.toBe(bodyLine);
});

// maxLength is a general field property; these tests exercise it through a
// field named "topic" only as an example, not because the mechanism itself
// knows the field's name or position.
const LIMITED_FIELD: ComposerField[] = [
  { key: "topic", label: "topic", placeholder: "what is this about", maxLength: 10 },
];

test("a field with maxLength clamps further typing once the cap is reached, rather than rejecting the keystroke", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  await press(stdin, "0123456789");
  await waitForFrame(lastFrame, "0123456789");
  await press(stdin, "X");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(lastFrame() ?? "").not.toContain("X");
  expect(lastFrame() ?? "").toContain("0123456789");
});

test("a single write that crosses maxLength in one event keeps only what fits, not the whole write or none of it", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  stdin.write("0123456789ABCDE");
  await waitForFrame(lastFrame, "0123456789");
  expect(lastFrame() ?? "").not.toContain("A");
});

test("backspace past a clamped value still works normally", async () => {
  const { lastFrame, stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} />);
  await press(stdin, "0123456789ABCDE");
  await waitForFrame(lastFrame, "0123456789");
  await press(stdin, "\x7f");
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

test("^s still submits a field at its maxLength normally", async () => {
  const onSubmit = vi.fn();
  const { stdin } = render(<Composer fields={LIMITED_FIELD} {...baseProps()} onSubmit={onSubmit} intent="fyi" />);
  await press(stdin, "0123456789ABCDE");
  stdin.write("\x13");
  await vi.waitFor(() => {
    expect(onSubmit).toHaveBeenCalledWith({ topic: "0123456789" }, "fyi");
  });
});

test("backspace removes the last character typed into the focused field", async () => {
  const { lastFrame, stdin } = render(<Composer fields={ONE_FIELD} {...baseProps()} />);
  stdin.write("hellx");
  stdin.write("\x7f");
  stdin.write("o");
  await waitForFrame(lastFrame, "hello");
  expect(lastFrame() ?? "").not.toContain("hellx");
});

// ink-testing-library's `render` hardcodes a 100-column fake stdout with no
// override, so a width-constrained assertion goes through Ink's own
// `render()` instead. Composer calls `useInput`, so this fake stdin must
// support raw mode or Ink throws instead of rendering.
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

// Modeled on ink-testing-library's own internal Stdin fake (write -> emit
// 'readable' then 'data', read -> hand back and clear the buffered chunk).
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

// `interactive: false` writes exactly one final frame, at unmount, so typed
// input must commit before unmounting to be captured.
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

  const placeholder = renderAtWidth(<Composer fields={longField} {...baseProps()} />, 60);
  const placeholderFrame = placeholder.unmountAndGetFrame();
  assertWrapsWithin60Columns(placeholderFrame);
  expect(placeholderFrame).toContain("detail");

  const longValue =
    "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon so someone please pick it up";
  const typed = renderAtWidth(<Composer fields={longField} {...baseProps()} />, 60);
  typed.stdin.write(longValue);
  await settleEventLoop();
  const typedFrame = typed.unmountAndGetFrame();
  assertWrapsWithin60Columns(typedFrame);
  // Checked word-by-word: a legitimate wrap boundary can fall between any two
  // of these words.
  expect(typedFrame).toContain("pipeline");
  expect(typedFrame).toContain("afternoon");
  expect(typedFrame).toContain("pick");
  expect(typedFrame).toContain("it up");
});
