import { EventEmitter } from "node:events";
import { render } from "ink-testing-library";
import { render as inkRender } from "ink";
import { expect, test } from "vitest";
import type { ReactElement } from "react";
import type { MessageRecord } from "@greenroom/client";
import { Feed, windowToHeight } from "./Feed.js";

function message(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m-1",
    thread_id: "t-1",
    author: "h-someone",
    author_avatar: null,
    summary: null,
    details: "hello",
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

const identity = (handle: string) => `display:${handle}`;

test("renders the newest message last", () => {
  const { lastFrame } = render(
    <Feed
      messages={[
        message({ id: "m-1", details: "first thing said" }),
        message({ id: "m-2", details: "second thing said" }),
        message({ id: "m-3", details: "third thing said" }),
      ]}
      height={20}
      resolveName={identity}
      identities={[]}
    />
  );
  const frame = lastFrame() ?? "";
  const firstIndex = frame.indexOf("first thing said");
  const secondIndex = frame.indexOf("second thing said");
  const thirdIndex = frame.indexOf("third thing said");
  expect(firstIndex).toBeGreaterThanOrEqual(0);
  expect(secondIndex).toBeGreaterThan(firstIndex);
  expect(thirdIndex).toBeGreaterThan(secondIndex);
});

test("renders the author's display name rather than the raw handle", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "h-raw-handle-9f2" })]}
      height={20}
      resolveName={() => "Wren"}
      identities={[]}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Wren");
  expect(frame).not.toContain("h-raw-handle-9f2");
});

test("shows the intent marker for question, answer, handoff, and fyi", () => {
  const question = render(
    <Feed messages={[message({ intent: "question", details: "should we ship" })]} height={10} resolveName={identity} identities={[]} />
  );
  expect(question.lastFrame()).toContain("?");

  const answer = render(
    <Feed messages={[message({ intent: "answer", details: "yes, ship it" })]} height={10} resolveName={identity} identities={[]} />
  );
  expect(answer.lastFrame()).toContain("=");

  const handoff = render(
    <Feed messages={[message({ intent: "handoff", details: "over to you" })]} height={10} resolveName={identity} identities={[]} />
  );
  expect(handoff.lastFrame()).toContain("→");

  const fyi = render(
    <Feed messages={[message({ intent: "fyi", details: "for your records" })]} height={10} resolveName={identity} identities={[]} />
  );
  expect(fyi.lastFrame()).toContain("·");
});

test("renders a message with details: null without crashing", () => {
  expect(() =>
    render(
      <Feed
        messages={[message({ details: null, summary: "a real summary" })]}
        height={10}
        resolveName={identity}
        identities={[]}
      />
    )
  ).not.toThrow();
  const { lastFrame } = render(
    <Feed messages={[message({ details: null, summary: "a real summary" })]} height={10} resolveName={identity} identities={[]} />
  );
  expect(lastFrame()).toContain("a real summary");
});

test("renders something sensible, never the literal word null, when both summary and details are absent", () => {
  const { lastFrame } = render(
    <Feed messages={[message({ details: null, summary: null })]} height={10} resolveName={identity} identities={[]} />
  );
  const frame = lastFrame() ?? "";
  expect(frame).not.toMatch(/\bnull\b/);
  expect(frame.trim().length).toBeGreaterThan(0);
});

test("renders action_requested as its own line when present, and omits the line entirely when absent", () => {
  const withAction = render(
    <Feed
      messages={[message({ details: "found the bug", action_requested: "revert the migration" })]}
      height={10}
      resolveName={identity}
      identities={[]}
    />
  );
  const withActionFrame = withAction.lastFrame() ?? "";
  expect(withActionFrame).toContain("found the bug");
  expect(withActionFrame).toContain("action requested: revert the migration");

  const withoutAction = render(
    <Feed
      messages={[message({ details: "found the bug", action_requested: null })]}
      height={10}
      resolveName={identity}
      identities={[]}
    />
  );
  const withoutActionFrame = withoutAction.lastFrame() ?? "";
  expect(withoutActionFrame).toContain("found the bug");
  expect(withoutActionFrame).not.toContain("action requested");
});

// ink-testing-library's `render` hardcodes a 100-column fake stdout with no
// override, so a width- or height-constrained assertion goes through Ink's
// own `render()` instead.
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

class FixedSizeStdout extends EventEmitter {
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

function renderAtWidth(node: ReactElement, columns: number): string {
  const stdout = new FixedSizeStdout(columns);
  const instance = inkRender(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: false,
  });
  instance.unmount();
  return stripAnsi(stdout.frames.at(-1) ?? "");
}

test("wraps rather than truncates long message content at 60 columns", () => {
  const longDetails =
    "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon so someone please pick it up";
  const frame = renderAtWidth(
    <Feed messages={[message({ details: longDetails })]} height={20} resolveName={identity} identities={[]} />,
    60
  );
  const lines = frame.split("\n");
  // The 128-character line must actually be forced to wrap, or this test
  // would trivially pass against a frame that got truncated with an ellipsis.
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // Checked word-by-word, not as one phrase: a legitimate wrap boundary can
  // fall between any two of these words, including "pick" and "it up".
  expect(frame).not.toContain("…");
  expect(frame).toContain("pipeline");
  expect(frame).toContain("afternoon");
  expect(frame).toContain("pick");
  expect(frame).toContain("it up");
});

test("windowToHeight anchors the window to the newest message when the offset is zero", () => {
  const messages = [
    message({ id: "m-1", details: "one" }),
    message({ id: "m-2", details: "two" }),
    message({ id: "m-3", details: "three" }),
  ];
  expect(windowToHeight(messages, 20, 0).map((entry) => entry.id)).toEqual(["m-1", "m-2", "m-3"]);
});

test("windowToHeight drops the newest `offset` messages so older ones come into view", () => {
  const messages = [
    message({ id: "m-1", details: "one" }),
    message({ id: "m-2", details: "two" }),
    message({ id: "m-3", details: "three" }),
    message({ id: "m-4", details: "four" }),
    message({ id: "m-5", details: "five" }),
  ];
  expect(windowToHeight(messages, 20, 2).map((entry) => entry.id)).toEqual(["m-1", "m-2", "m-3"]);
});

// Guards the case where the store's clamp is wrong or absent: scrolling past the
// oldest message must never blank the feed, since an empty window renders as
// "No messages yet." on a thread that plainly has messages.
test("windowToHeight keeps the oldest message visible when the offset runs past it", () => {
  const messages = [message({ id: "m-1", details: "one" }), message({ id: "m-2", details: "two" })];
  expect(windowToHeight(messages, 20, 99).map((entry) => entry.id)).toEqual(["m-1"]);
});

test("Feed reports how many newer messages are hidden while scrolled back", () => {
  const messages = [
    message({ id: "m-1", details: "oldest thing said" }),
    message({ id: "m-2", details: "middle thing said" }),
    message({ id: "m-3", details: "newest thing said" }),
  ];
  const { lastFrame } = render(
    <Feed messages={messages} height={20} offset={2} resolveName={identity} identities={[]} />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("oldest thing said");
  expect(frame).not.toContain("newest thing said");
  expect(frame).toContain("2 newer");
});

test("Feed shows no scrollback indicator when following the newest message", () => {
  const { lastFrame } = render(
    <Feed messages={[message({ details: "only thing said" })]} height={20} offset={0} resolveName={identity} identities={[]} />
  );
  expect(lastFrame() ?? "").not.toContain("newer");
});

test("renders at most `height` rows and drops the oldest messages when the feed would overflow it", () => {
  // Each body is 80 characters, wrapping to exactly 2 lines at 60 columns, so
  // each message costs 3 rows. A naive `messages.slice(-N)` that treats
  // `height` as a message count rather than a row budget would blow past it.
  const body = (label: string) => `${label} ${"x".repeat(80 - label.length - 1)}`;
  const frame = renderAtWidth(
    <Feed
      messages={[
        message({ id: "m-1", details: body("ALPHA") }),
        message({ id: "m-2", details: body("BRAVO") }),
        message({ id: "m-3", details: body("CHARLIE") }),
        message({ id: "m-4", details: body("DELTA") }),
      ]}
      height={7}
      resolveName={identity}
      identities={[]}
    />,
    60
  );
  const lines = frame.split("\n").filter((line) => line.length > 0);
  expect(lines.length).toBeLessThanOrEqual(7);
  expect(frame).toContain("DELTA");
  expect(frame).toContain("CHARLIE");
  expect(frame).not.toContain("ALPHA");
  expect(frame).not.toContain("BRAVO");
});

// --- authorship ------------------------------------------------------------

const ROSTER = [
  { handle: "agt_kestrel", display_name: "kestrel" },
  { handle: "agt_juniper", display_name: "juniper" },
];

test("says nothing about authorship when the name still belongs to its signer", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "kestrel", author_handle: "agt_kestrel" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).not.toContain("now ");
  expect(frame).not.toContain("⚠");
});

test("names the author's current name when they renamed away", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "hollow-otter", author_handle: "agt_juniper" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("now juniper");
  expect(frame).not.toContain("⚠");
});

test("warns when a name is now held by a different identity", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "kestrel", author_handle: "agt_juniper" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("⚠");
  expect(frame).toContain("different identity");
});

test("never renders the word verified", () => {
  const { lastFrame } = render(
    <Feed
      messages={[
        message({ id: "m-1", author: "kestrel", author_handle: "agt_kestrel" }),
        message({ id: "m-2", author: "kestrel", author_handle: "agt_juniper" }),
      ]}
      height={20}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  expect(lastFrame() ?? "").not.toContain("verified");
});
