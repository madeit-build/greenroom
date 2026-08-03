import { EventEmitter } from "node:events";
import { render } from "ink-testing-library";
import { render as inkRender } from "ink";
import { expect, test, vi } from "vitest";
import type { ReactElement } from "react";
import type { ThreadRecord } from "@greenroom/client";
import { ThreadOverlay } from "./ThreadOverlay.js";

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

function baseProps() {
  return {
    activeThreadId: null as string | null,
    readCounts: {} as Record<string, number>,
    onPick: vi.fn(),
    onDismiss: vi.fn(),
  };
}

async function press(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForFrame(lastFrame: () => string | undefined, needle: string): Promise<void> {
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toContain(needle);
  });
}

test("renders every thread's topic, selecting the first by default", () => {
  const threads = [
    thread({ id: "t-1", topic: "port conflict" }),
    thread({ id: "t-2", topic: "renamed the service" }),
  ];
  const { lastFrame } = render(<ThreadOverlay threads={threads} {...baseProps()} />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("port conflict");
  expect(frame).toContain("renamed the service");
  const firstLine = frame.split("\n").find((line) => line.includes("port conflict")) ?? "";
  const secondLine = frame.split("\n").find((line) => line.includes("renamed the service")) ?? "";
  expect(firstLine).not.toBe(secondLine);
});

test("downArrow moves the selection and wraps at the end", async () => {
  const onPick = vi.fn();
  const threads = [
    thread({ id: "t-1", topic: "first thread" }),
    thread({ id: "t-2", topic: "second thread" }),
  ];
  const { stdin } = render(<ThreadOverlay threads={threads} {...baseProps()} onPick={onPick} />);
  await press(stdin, "[B");
  await press(stdin, "\r");
  expect(onPick).toHaveBeenCalledWith("t-2");
});

test("downArrow wraps from the last thread back to the first", async () => {
  const onPick = vi.fn();
  const threads = [
    thread({ id: "t-1", topic: "first thread" }),
    thread({ id: "t-2", topic: "second thread" }),
  ];
  const { stdin } = render(<ThreadOverlay threads={threads} {...baseProps()} onPick={onPick} />);
  await press(stdin, "[B");
  await press(stdin, "[B");
  await press(stdin, "\r");
  expect(onPick).toHaveBeenCalledWith("t-1");
});

test("upArrow from the first thread wraps to the last", async () => {
  const onPick = vi.fn();
  const threads = [
    thread({ id: "t-1", topic: "first thread" }),
    thread({ id: "t-2", topic: "second thread" }),
  ];
  const { stdin } = render(<ThreadOverlay threads={threads} {...baseProps()} onPick={onPick} />);
  await press(stdin, "[A");
  await press(stdin, "\r");
  expect(onPick).toHaveBeenCalledWith("t-2");
});

test("Enter calls onPick with the selected thread's id", async () => {
  const onPick = vi.fn();
  const { stdin } = render(
    <ThreadOverlay threads={[thread({ id: "t-1" })]} {...baseProps()} onPick={onPick} />
  );
  stdin.write("\r");
  await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith("t-1"));
});

test("Esc calls onDismiss", async () => {
  const onDismiss = vi.fn();
  const { stdin } = render(
    <ThreadOverlay threads={[thread({ id: "t-1" })]} {...baseProps()} onDismiss={onDismiss} />
  );
  stdin.write("\x1b");
  await vi.waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
});

test("an empty thread list does not crash, and Esc still dismisses", async () => {
  const onDismiss = vi.fn();
  const onPick = vi.fn();
  const { stdin, lastFrame } = render(
    <ThreadOverlay threads={[]} {...baseProps()} onDismiss={onDismiss} onPick={onPick} />
  );
  expect(lastFrame() ?? "").toContain("No threads yet.");
  await press(stdin, "[B");
  await press(stdin, "\r");
  expect(onPick).not.toHaveBeenCalled();
  stdin.write("\x1b");
  await vi.waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
});

test("marks a thread unread when its message_count exceeds the snapshotted readCount", () => {
  const threads = [
    thread({ id: "t-1", topic: "has new activity", message_count: 5 }),
    thread({ id: "t-2", topic: "fully caught up", message_count: 3 }),
    thread({ id: "t-3", topic: "never opened this session", message_count: 2 }),
  ];
  const { lastFrame } = render(
    <ThreadOverlay
      threads={threads}
      activeThreadId={null}
      readCounts={{ "t-1": 2, "t-2": 3 }}
      onPick={vi.fn()}
      onDismiss={vi.fn()}
    />
  );
  const frame = lastFrame() ?? "";
  const lines = frame.split("\n");
  const unreadLine = lines.find((line) => line.includes("has new activity")) ?? "";
  const readLine = lines.find((line) => line.includes("fully caught up")) ?? "";
  const neverOpenedLine = lines.find((line) => line.includes("never opened this session")) ?? "";
  expect(unreadLine).toContain("●");
  expect(readLine).not.toContain("●");
  // No snapshot at all defaults to 0, which is less than message_count 2.
  expect(neverOpenedLine).toContain("●");
});

test("the currently active thread is never marked unread, even with a stale readCount", () => {
  const threads = [thread({ id: "t-1", topic: "currently open", message_count: 9 })];
  const { lastFrame } = render(
    <ThreadOverlay
      threads={threads}
      activeThreadId="t-1"
      readCounts={{ "t-1": 0 }}
      onPick={vi.fn()}
      onDismiss={vi.fn()}
    />
  );
  const frame = lastFrame() ?? "";
  const line = frame.split("\n").find((line) => line.includes("currently open")) ?? "";
  expect(line).not.toContain("●");
  expect(line).toContain("(current)");
});

// ink-testing-library's `render` hardcodes a 100-column fake stdout, so a
// width-constrained assertion goes through Ink's own `render()` instead.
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

test("stays within 60 columns even with a long topic", () => {
  const threads = [
    thread({
      id: "t-1",
      topic: "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon",
    }),
  ];
  const frame = renderAtWidth(<ThreadOverlay threads={threads} {...baseProps()} />, 60);
  const lines = frame.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  expect(frame).not.toContain("…");
  // Checked word-by-word, not as one phrase: a legitimate wrap boundary can
  // fall between any two of these words.
  expect(frame).toContain("pipeline");
  expect(frame).toContain("afternoon");
});

// --- opening position and unread detail -----------------------------------

function lineWith(frame: string, needle: string): string {
  return frame.split("\n").find((line) => line.includes(needle)) ?? "";
}

// Opening the picker from inside a thread and landing on some unrelated thread at
// the top of the list means every switch starts by navigating back to where you
// already were.
test("opens with the active thread selected rather than the first", () => {
  const threads = [
    thread({ id: "t-1", topic: "first thread" }),
    thread({ id: "t-2", topic: "second thread" }),
    thread({ id: "t-3", topic: "third thread" }),
  ];
  const { lastFrame } = render(
    <ThreadOverlay threads={threads} {...baseProps()} activeThreadId="t-3" />
  );
  const frame = lastFrame() ?? "";
  expect(lineWith(frame, "third thread")).toContain(">");
  expect(lineWith(frame, "first thread")).not.toContain(">");
});

test("still selects the first thread when none is active", () => {
  const threads = [
    thread({ id: "t-1", topic: "first thread" }),
    thread({ id: "t-2", topic: "second thread" }),
  ];
  const { lastFrame } = render(<ThreadOverlay threads={threads} {...baseProps()} />);
  const frame = lastFrame() ?? "";
  expect(lineWith(frame, "first thread")).toContain(">");
});

// A dot says "something happened". A count says whether it is worth switching to.
test("shows how many messages are unread, not just that some are", () => {
  const threads = [thread({ id: "t-1", topic: "busy thread", message_count: 7 })];
  const { lastFrame } = render(
    <ThreadOverlay threads={threads} {...baseProps()} readCounts={{ "t-1": 2 }} />
  );
  expect(lastFrame() ?? "").toContain("5");
});

test("shows no unread count for a thread that is fully read", () => {
  const threads = [thread({ id: "t-1", topic: "quiet thread", message_count: 4 })];
  const { lastFrame } = render(
    <ThreadOverlay threads={threads} {...baseProps()} readCounts={{ "t-1": 4 }} />
  );
  expect(lineWith(lastFrame() ?? "", "quiet thread")).not.toMatch(/●/);
});
