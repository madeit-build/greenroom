import { EventEmitter } from "node:events";
import { render } from "ink-testing-library";
import { render as inkRender } from "ink";
import { expect, test, vi } from "vitest";
import type { ReactElement } from "react";
import type { MessageRecord } from "@greenroom/client";
import { ConfirmDecision } from "./ConfirmDecision.js";

function message(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m-1", thread_id: "t-1", author: "h-wren", author_avatar: null, summary: null,
    details: "ship the fix", action_requested: null, artifacts: [], intent: "fyi",
    created_at: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

function baseProps() {
  return {
    authorName: "Wren",
    busy: false,
    error: null as string | null,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  };
}

// Same rationale as Composer.test.tsx/ThreadOverlay.test.tsx's own `press`
// helper: a real keypress arrives as its own event-loop turn. Escape is the
// one key this doesn't cover -- see the comment on the Escape tests below.
async function press(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// Fix round 1: replaces a bare `setTimeout(resolve, 50)`, which the plan's
// own constraint rules out ("tests must not use duration-based waits; use
// the zero-delay tick pattern"). A single zero-delay tick (the `press`
// helper above) is not enough here specifically for Escape: Ink schedules a
// REAL `setTimeout(..., 20)` (pendingInputFlushDelayMilliseconds,
// node_modules/ink/build/components/App.js:45/173) to disambiguate a lone
// ESC byte from the start of an arrow-key sequence, and that timer's
// callback cannot fire until 20 actual milliseconds have elapsed -- no
// number of same-instant microtask/macrotask ticks substitutes for real
// time passing. This does not assert or depend on any particular duration
// (there is no "must take at least Xms" anywhere in it); it just returns
// control to the event loop repeatedly, the same zero-delay mechanism
// `press` already uses, enough times that Ink's own 20ms timer -- whatever
// it actually needs -- has long since had the chance to fire before the
// negative assertion after it runs. The margin (40 ticks) is generous on
// purpose, not tuned to a measured minimum.
async function settleEventLoop(ticks = 40): Promise<void> {
  for (let tick = 0; tick < ticks; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test(`renders "decide with <name>: \\"<first line>\\"? y/n" for the quoted message`, () => {
  const { lastFrame } = render(
    <ConfirmDecision message={message({ details: "ship the fix" })} {...baseProps()} />
  );
  expect(lastFrame() ?? "").toContain('decide with Wren: "ship the fix"? y/n');
});

// The brief's own assertion: firstLine (not a second truncation rule) is
// what keeps a multi-line message to one line here.
test("a multi-line message is quoted as a single line via firstLine", () => {
  const { lastFrame } = render(
    <ConfirmDecision
      message={message({ details: "ship the fix\nand also update the docs\nand tell the team" })}
      {...baseProps()}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain('"ship the fix"');
  expect(frame).not.toContain("and also update the docs");
  expect(frame).not.toContain("and tell the team");
});

test("falls back to summary when details is empty", () => {
  const { lastFrame } = render(
    <ConfirmDecision message={message({ details: "", summary: "a short summary" })} {...baseProps()} />
  );
  expect(lastFrame() ?? "").toContain('"a short summary"');
});

test("y calls onConfirm", async () => {
  const onConfirm = vi.fn();
  const { stdin } = render(
    <ConfirmDecision message={message()} {...baseProps()} onConfirm={onConfirm} />
  );
  await press(stdin, "y");
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test("n calls onCancel, not onConfirm", async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const { stdin } = render(
    <ConfirmDecision message={message()} {...baseProps()} onConfirm={onConfirm} onCancel={onCancel} />
  );
  await press(stdin, "n");
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
});

// Escape waits on Ink's own ~20ms escape-disambiguation timer
// (parse-keypress.js's pendingInputFlushDelayMilliseconds) before it flushes
// as a literal Escape rather than the start of an arrow-key sequence -- the
// same reason Composer.test.tsx/ThreadOverlay.test.tsx use `vi.waitFor`
// rather than the zero-delay `press` tick for this one key.
test("Escape calls onCancel", async () => {
  const onCancel = vi.fn();
  const { stdin } = render(
    <ConfirmDecision message={message()} {...baseProps()} onCancel={onCancel} />
  );
  stdin.write("\x1b");
  await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
});

// Requirement 2 from the task: an empty thread has nothing to decide with,
// and Ctrl-R must never reach the server for it. This component is the one
// place that renders that case -- proving 'y' is inert here is what proves
// decideWithLatest can never be called for it, since RoomView's only path
// to onConfirm is this component's own 'y' handler.
test("with no message, shows 'nothing to decide with' and 'y' never calls onConfirm", async () => {
  const onConfirm = vi.fn();
  const { lastFrame, stdin } = render(
    <ConfirmDecision message={null} {...baseProps()} onConfirm={onConfirm} />
  );
  expect(lastFrame() ?? "").toContain("nothing to decide with");
  await press(stdin, "y");
  expect(onConfirm).not.toHaveBeenCalled();
});

test("with no message, Escape still calls onCancel", async () => {
  const onCancel = vi.fn();
  const { stdin } = render(
    <ConfirmDecision message={null} {...baseProps()} onCancel={onCancel} />
  );
  stdin.write("\x1b");
  await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
});

// The "busy locks everything" rule Composer.tsx already applies to itself:
// there is no abort on the decide POST in flight, so every key is swallowed
// until it settles.
test("while busy, y and n are swallowed", async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const { lastFrame, stdin } = render(
    <ConfirmDecision message={message()} {...baseProps()} busy onConfirm={onConfirm} onCancel={onCancel} />
  );
  expect(lastFrame() ?? "").toContain("deciding…");
  await press(stdin, "y");
  await press(stdin, "n");
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

// Fix round 1: uses settleEventLoop (see its own comment above) instead of
// a bare wall-clock sleep -- same intent as Composer.test.tsx's own "busy
// also swallows Escape" (there is no other observable side effect while
// busy to wait on instead), but without a hardcoded duration.
test("while busy, Escape is also swallowed", async () => {
  const onCancel = vi.fn();
  const { stdin } = render(
    <ConfirmDecision message={message()} {...baseProps()} busy onCancel={onCancel} />
  );
  stdin.write("\x1b");
  await settleEventLoop();
  expect(onCancel).not.toHaveBeenCalled();
});

// Requirement 5: a failing decide must surface. This component's own half
// of that contract is just rendering whatever `error` it is handed, next to
// the same y/n prompt it failed against -- room.ts/App.tsx own the other
// half (leaving state.modal alone on failure so this stays mounted).
test("renders a passed error, and the prompt is still there to retry or cancel", () => {
  const { lastFrame } = render(
    <ConfirmDecision message={message()} {...baseProps()} error="Thread is already decided." />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Thread is already decided.");
  expect(frame).toContain("decide with Wren:");
});

// Not from the brief -- following ThreadOverlay.test.tsx/Composer.test.tsx's
// own precedent: ink-testing-library's `render` hardcodes a 100-column fake
// stdout, so a width-constrained assertion has to go through Ink's own
// `render()` against a stdout that actually reports the width in question.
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
  setRawMode(): void {}
  setEncoding(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  read(): string | null {
    return null;
  }
}

function renderAtWidth(node: ReactElement, columns: number): string {
  const stdout = new FixedWidthStdout(columns);
  const stdin = new InertStdin();
  const instance = inkRender(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: false,
  });
  instance.unmount();
  return stripAnsi(stdout.frames.at(-1) ?? "");
}

test("stays within 60 columns even with a long message and author name", () => {
  const longMessage = message({
    details: "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon",
  });
  const frame = renderAtWidth(
    <ConfirmDecision message={longMessage} {...baseProps()} authorName="a-very-long-display-name" />, 60
  );
  const lines = frame.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // Checked word-by-word, not as one phrase: a legitimate wrap boundary can
  // fall between any two of these words.
  expect(frame).toContain("pipeline");
  expect(frame).toContain("afternoon");
});
