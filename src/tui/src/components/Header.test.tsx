import { render } from "ink-testing-library";
import { expect, test } from "vitest";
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
