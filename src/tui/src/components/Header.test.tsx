import { EventEmitter } from "node:events";
import { render } from "ink-testing-library";
import { render as inkRender } from "ink";
import { expect, test } from "vitest";
import type { ReactElement } from "react";
import type { RoomState } from "../room.js";
import { Header } from "./Header.js";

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

test("renders the app name", () => {
  const { lastFrame } = render(<Header state={state()} you="h-me" />);
  expect(lastFrame()).toContain("Greenroom");
});

test("renders one dot per present identity, with the human's own name marked", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [
          { agent_handle: "h-me", client_type: "human", status: "active", avatar: null, current_repo: null, current_branch: null, last_seen_at: "now" },
          { agent_handle: "h-wren", client_type: "agent", status: "active", avatar: null, current_repo: null, current_branch: null, last_seen_at: "now" },
        ],
        identities: [
          { handle: "h-me", display_name: "Matt", avatar: null },
          { handle: "h-wren", display_name: "Wren", avatar: null },
        ],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Matt (you)");
  expect(frame).toContain("Wren");
  expect(frame).not.toContain("Wren (you)");
  expect((frame.match(/●/g) ?? []).length).toBe(2);
});

// The API already computes online/offline from the presence TTL; the header
// used to render every record with the same filled dot, so a dormant agent was
// indistinguishable from a working one.
test("distinguishes an offline agent from a present one", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [
          { agent_handle: "h-me", client_type: "human", status: "online", avatar: null, current_repo: null, current_branch: null, last_seen_at: "now" },
          { agent_handle: "h-ghost", client_type: "agent", status: "offline", avatar: null, current_repo: null, current_branch: null, last_seen_at: "earlier" },
        ],
        identities: [
          { handle: "h-me", display_name: "Matt", avatar: null },
          { handle: "h-ghost", display_name: "Ghost", avatar: null },
        ],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect((frame.match(/●/g) ?? []).length).toBe(1);
  expect((frame.match(/○/g) ?? []).length).toBe(1);
  expect(frame).toContain("Ghost");
});

// Four agents in four worktrees of one repo render as four identical dots
// without this. The branch is what actually tells them apart.
test("shows which workspace an agent is in", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [{
          agent_handle: "h-wren", client_type: "agent", status: "online", avatar: null,
          current_repo: "madeit-build/greenroom", current_branch: "decleezy/tui-keymap",
          last_seen_at: "now",
        }],
        identities: [{ handle: "h-wren", display_name: "Wren", avatar: null }],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Wren");
  expect(frame).toContain("greenroom");
  expect(frame).toContain("decleezy/tui-keymap");
  // The owner is the same word repeated once per agent when everyone is in one
  // repo, which is the common case and pure noise.
  expect(frame).not.toContain("madeit-build");
});

test("says nothing about a workspace it was never told about", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [{
          agent_handle: "h-wren", client_type: "agent", status: "online", avatar: null,
          current_repo: null, current_branch: null, last_seen_at: "now",
        }],
        identities: [{ handle: "h-wren", display_name: "Wren", avatar: null }],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("Wren");
  // No empty brackets, no "unknown", no placeholder standing in for a fact
  // nobody supplied.
  expect(frame).not.toContain("()");
  expect(frame).not.toContain("unknown");
});

test("truncates a long branch so one agent cannot dominate the roster line", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [{
          agent_handle: "h-wren", client_type: "agent", status: "online", avatar: null,
          current_repo: "madeit-build/greenroom",
          current_branch: "decleezy/an-extremely-long-branch-name-that-would-wrap-badly",
          last_seen_at: "now",
        }],
        identities: [{ handle: "h-wren", display_name: "Wren", avatar: null }],
      })}
      you="h-me"
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).not.toContain("that-would-wrap-badly");
  expect(frame).toContain("…");
});

test("falls back to the raw handle when the roster has no matching identity", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        presence: [{ agent_handle: "h-ghost", client_type: "agent", status: "active", avatar: null, current_repo: null, current_branch: null, last_seen_at: "now" }],
      })}
      you="h-me"
    />
  );
  expect(lastFrame()).toContain("h-ghost");
});

test("shows the active thread's topic", () => {
  const { lastFrame } = render(
    <Header
      state={state({
        activeThreadId: "t-1",
        threads: [{
          id: "t-1", topic: "port conflict", summary: "", created_by: "h-me", repo: null, branch: null,
          tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
          last_message_author: null, last_message_author_handle: null, message_count: 0,
          has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
          parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
          decision_message_id: null, decided_by: null,
        }],
      })}
      you="h-me"
    />
  );
  expect(lastFrame()).toContain("port conflict");
});

test("shows disconnected when the socket says so", () => {
  const { lastFrame } = render(<Header state={state({ status: "disconnected" })} you="h-me" />);
  expect(lastFrame()).toContain("disconnected");
});

test("shows not authorized when the socket says so", () => {
  const { lastFrame } = render(<Header state={state({ status: "unauthorized" })} you="h-me" />);
  expect(lastFrame()).toContain("not authorized");
});

// ink-testing-library's `render` hardcodes a 100-column fake stdout with no
// way to override it, so a 60-column render drives Ink's own `render()`
// directly against a minimal fake stdout instead.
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

function renderAtWidth(node: ReactElement, columns: number): string {
  const stdout = new FixedWidthStdout(columns);
  const instance = inkRender(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: false,
  });
  instance.unmount();
  return stripAnsi(stdout.frames.at(-1) ?? "");
}

test("stays within 60 columns even with a long topic and a crowded roster", () => {
  const longTopic =
    "the deploy pipeline is stuck again and nobody has looked at the queue since yesterday afternoon";
  const crowd = Array.from({ length: 10 }, (_, index) => ({
    agent_handle: `h-agent-${index}`,
    client_type: "agent",
    status: "active",
    avatar: null,
    current_repo: null,
    current_branch: null,
    last_seen_at: "now",
  }));
  const identities = crowd.map((presence, index) => ({
    handle: presence.agent_handle,
    display_name: `Agent Longname Number ${index}`,
    avatar: null,
  }));

  const frame = renderAtWidth(
    <Header
      state={state({
        activeThreadId: "t-1",
        threads: [{
          id: "t-1", topic: longTopic, summary: "", created_by: "h-me", repo: null, branch: null,
          tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
          last_message_author: null, last_message_author_handle: null, message_count: 0,
          has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
          parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
          decision_message_id: null, decided_by: null,
        }],
        presence: crowd,
        identities,
      })}
      you="h-me"
    />,
    60
  );

  const lines = frame.split("\n");
  // The near-100-character topic plus ten long-named identities must force
  // wrapping onto more than one line, or this test would trivially pass
  // against a frame that got truncated instead.
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // Line length alone doesn't prove `flexWrap` is doing the wrapping: Ink's
  // default word-wrap also keeps lines under 60 columns, but by fragmenting
  // each identity into an unreadable, interleaved mess. Asserting every
  // display name survives intact catches that regression.
  for (const identity of identities) {
    expect(frame).toContain(identity.display_name);
  }
});

// The crowded test above carries no workspace context, so nothing else covers
// the widest chunk this component renders: name plus repo plus branch. Ink
// word-wraps inside a Text, so this does not fail on an untruncated branch
// (checked by disabling truncation and watching it still pass) - it guards the
// layout against a future change that stops wrapping, not against branch length.
test("stays within 60 columns with a crowded roster that all carry workspace context", () => {
  const crowd = Array.from({ length: 8 }, (_, index) => ({
    agent_handle: `h-agent-${index}`,
    client_type: "agent",
    status: "online",
    avatar: null,
    current_repo: "madeit-build/greenroom",
    current_branch: `decleezy/some-fairly-long-branch-name-${index}`,
    last_seen_at: "now",
  }));
  const identities = crowd.map((presence, index) => ({
    handle: presence.agent_handle,
    display_name: `Agent Longname Number ${index}`,
    avatar: null,
  }));

  const frame = renderAtWidth(
    <Header state={state({ presence: crowd, identities })} you="h-me" />,
    60
  );

  const lines = frame.split("\n");
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  for (const identity of identities) {
    expect(frame).toContain(identity.display_name);
  }
});

// --- keymap ---------------------------------------------------------------

test("advertises the global chords, which are otherwise discoverable only by reading the source", () => {
  const { lastFrame } = render(<Header state={state()} you="h-me" />);
  const frame = lastFrame() ?? "";
  expect(frame).toContain("^K");
  expect(frame).toContain("threads");
  expect(frame).toContain("^N");
});

test("omits chords that would do nothing in the current state", () => {
  const { lastFrame } = render(<Header state={state()} you="h-me" />);
  const frame = lastFrame() ?? "";
  // No thread open, so neither deciding nor scrolling is available.
  expect(frame).not.toContain("^R");
  expect(frame).not.toContain("PgUp");
});

test("shows no keymap while a modal owns the screen, since every global chord is gated off", () => {
  const { lastFrame } = render(
    <Header state={state({ modal: "threadPicker" })} you="h-me" />
  );
  expect(lastFrame() ?? "").not.toContain("^K");
});

// The full keymap is about 75 columns, so at 60 it MUST wrap. An earlier version of
// this test used a state with nothing unread, which dropped the ^U chord and left the
// line short enough to fit — so it asserted a width that was never at risk and would
// have passed with flexWrap removed entirely. `readCounts` is left empty and a second
// thread carries messages specifically to force ^U into the list.
test("wraps the full keymap rather than fragmenting a chord, at 60 columns", () => {
  const frame = renderAtWidth(
    <Header
      state={state({
        activeThreadId: "t-1",
        threads: [
          {
            id: "t-1", topic: "short", summary: "", created_by: "h-me", repo: null, branch: null,
            tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
            last_message_author: null, last_message_author_handle: null, message_count: 0,
            has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
            parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
            decision_message_id: null, decided_by: null,
          },
          {
            id: "t-2", topic: "unread one", summary: "", created_by: "h-me", repo: null, branch: null,
            tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
            last_message_author: null, last_message_author_handle: null, message_count: 4,
            has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
            parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
            decision_message_id: null, decided_by: null,
          },
        ],
        scrollOffset: 3,
      })}
      you="h-me"
    />,
    60
  );
  for (const line of frame.split("\n")) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // Every chord present, so the line really is over-width and really did wrap.
  for (const chord of ["^K", "^N", "^U", "^R", "PgUp", "^B"]) {
    expect(frame).toContain(chord);
  }
  // This pair of assertions is what actually gives the test teeth, and they were
  // arrived at by removing flexWrap and looking at the frame rather than by
  // reasoning about Ink. Without flexWrap the render is:
  //
  //   ^K threads^N new^U unread ^R decidePgUp scroll^B newest
  //
  // Ink still keeps the frame inside 60 columns and still keeps every label
  // intact, so neither a width assertion nor a substring-per-chord assertion can
  // tell the two apart. What collapses is the trailing separator between chunks,
  // which is the whole reason the keymap is readable.
  expect(frame).toContain("threads  ^N");
  expect(frame).toContain("new  ^U");
});

test("keeps the keymap inside 60 columns alongside a long topic and a crowded roster", () => {
  const crowd = Array.from({ length: 8 }, (_, index) => ({
    agent_handle: `h-agent-${index}`,
    client_type: "agent",
    status: "active",
    avatar: null,
    current_repo: null,
    current_branch: null,
    last_seen_at: "now",
  }));
  const frame = renderAtWidth(
    <Header
      state={state({
        activeThreadId: "t-1",
        threads: [{
          id: "t-1",
          topic: "the deploy pipeline is stuck again and nobody has looked at it",
          summary: "", created_by: "h-me", repo: null, branch: null,
          tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
          last_message_author: null, last_message_author_handle: null, message_count: 0,
          has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
          parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
          decision_message_id: null, decided_by: null,
        }],
        presence: crowd,
      })}
      you="h-me"
    />,
    60
  );
  for (const line of frame.split("\n")) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // Present, not merely fitting: a keymap that wrapped itself out of existence
  // would pass a width assertion trivially.
  expect(frame).toContain("^K");
});
