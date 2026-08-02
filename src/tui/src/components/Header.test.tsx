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
    // RoomState gained these three after this fixture was first written
    // (Tasks 12-14's own modal/pending/readCounts); defaulted here the same
    // way room.ts's own initialState() does, so a caller that overrides none
    // of them still gets a structurally valid RoomState instead of relying
    // on `overrides` to always supply required fields it was never written
    // to guarantee.
    pending: false,
    modal: "none",
    readCounts: {},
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

// Not from the brief -- added in fix round 1. ink-testing-library's own
// `render` hardcodes a 100-column fake stdout with no way to override it
// (node_modules/ink-testing-library/build/index.js: `get columns() { return
// 100; }`, and its exported `render(tree)` takes no second argument at all --
// confirmed by reading its source, the same way Step 1 confirmed Ink 7's
// render API before building on it). So a 60-column render cannot go through
// that wrapper; this drives Ink's own `render()` directly against a minimal
// fake stdout that reports the width we want instead.
function stripAnsi(text: string): string {
  // Covers every CSI sequence Ink emits here (color, bold, cursor movement,
  // erase) -- enough to measure visible width without adding a dependency
  // this workspace doesn't actually declare.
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
    // Explicit, not relied on via isTTY auto-detection: non-interactive mode
    // writes exactly one final frame at unmount instead of a stream of
    // cursor-movement redraws, which is what makes `frames.at(-1)` reliably
    // the full rendered output here.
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
  // A hostile fixture -- a near-100-character topic plus ten identities with
  // long display names -- must actually be forced to wrap onto more than one
  // line for this test to mean anything; otherwise it would trivially pass
  // against a frame that simply got truncated or never rendered.
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(60);
  }
  // The line-length check alone does not actually exercise `flexWrap="wrap"`
  // on the roster row: verified live by removing it -- Ink's own per-Text
  // word-wrap default already keeps every line under 60 columns on its own,
  // it just does so by fragmenting each identity's dot and name into an
  // unreadable, column-interleaved mess (confirmed by rendering both
  // versions and diffing the frames), which the line-length assertion alone
  // cannot tell apart from the legible, one-identity-per-wrapped-row output
  // `flexWrap` actually produces. Asserting every display name survives
  // intact is what catches that regression: it fails the moment a name gets
  // torn across the interleaved layout.
  for (const identity of identities) {
    expect(frame).toContain(identity.display_name);
  }
});
