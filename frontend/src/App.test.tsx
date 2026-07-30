import { afterEach, describe, expect, test, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import App from "./App";

// Controllable per-test: the thread-detail the mocked useThread returns, and
// the spy the mocked useMarkRead hands back, so the read-receipt test can
// seed a loaded thread and assert the receipt posts.
const markReadSpy = vi.fn();
let threadsData: unknown[] = [];
let threadDetail: unknown = undefined;
let presenceData: unknown[] = [];
let identityRosterData: unknown[] = [];

// Heartbeat spies: `mutate` matches real react-query behaviour by staying a
// stable reference across renders, while the wrapper object below it is
// rebuilt on every call, matching react-query v5's useMutation result (a
// fresh object literal per render even though `mutate` itself is memoized).
const heartbeatPresenceSpy = vi.fn();
const heartbeatHostSpy = vi.fn();

// The fully-wired App reaches every query/mutation hook and the live-updates
// socket. Mock the network-touching modules the way each seam's own test
// already does, so this shell-level test stays deterministic and silent
// (no real fetch/WebSocket attempts against a backend that isn't running).
vi.mock("@/lib/api/queries", () => ({
  useSessionConfig: () => ({ data: undefined }),
  useThreads: () => ({ data: threadsData }),
  useThread: () => ({ data: threadDetail }),
  usePresence: () => ({ data: presenceData }),
  useIdentityRoster: () => ({ data: identityRosterData }),
  useBridgeStatus: () => ({ data: [] }),
  useBridgeConfig: () => ({ data: undefined }),
  useBridgeEvents: () => ({ data: [] }),
}));

vi.mock("@/lib/api/mutations", () => ({
  useCreateThread: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useDecideThread: () => ({ mutate: vi.fn(), isPending: false }),
  useMarkRead: () => ({ mutate: markReadSpy }),
  useSaveBridgeConfig: () => ({ mutate: vi.fn(), isPending: false }),
  useClaimIdentity: () => ({ mutate: vi.fn(), isPending: false }),
  useHeartbeatPresence: () => ({ mutate: heartbeatPresenceSpy }),
  useHeartbeatHost: () => ({ mutate: heartbeatHostSpy }),
  useClaimDelivery: () => ({ mutateAsync: vi.fn().mockRejectedValue(new Error("No pending delivery found")) }),
  useAckDelivery: () => ({ mutateAsync: vi.fn() }),
  useReleaseDelivery: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/lib/useLiveUpdates", () => ({
  useLiveUpdates: () => ({ connectionStatus: "live updates connected" }),
}));

function makeThread(overrides: Record<string, unknown> = {}) {
  return {
    id: "T1", topic: "Deploy the box", summary: "Rebuild before 5pm",
    created_by: "cipher", repo: "made-it/box", branch: "main", tags: [],
    status: "open", created_at: "2026-07-19T09:00:00Z", updated_at: "2026-07-19T09:10:00Z",
    latest_message_at: "2026-07-19T09:10:00Z", last_message_author: "cipher",
    message_count: 2, has_action_requested: false, latest_message_mentions: [],
    latest_message_has_broadcast: false, parent_thread_id: null, source_message_id: null,
    resolved_at: null, resolution_note: null, ...overrides,
  };
}

function makeMessage(id: string) {
  return {
    id, thread_id: "T1", author: "cipher", author_avatar: null,
    summary: "note", details: "body", action_requested: null, artifacts: [],
    created_at: "2026-07-19T09:10:00Z",
  };
}

describe("App shell", () => {
  afterEach(() => {
    threadsData = [];
    threadDetail = undefined;
    presenceData = [];
    identityRosterData = [];
    markReadSpy.mockClear();
    heartbeatPresenceSpy.mockClear();
    heartbeatHostSpy.mockClear();
    window.localStorage.clear();
  });

  test("renders the agent-collab brand in the header", () => {
    renderWithProviders(<App />);
    expect(screen.getByText("agent-collab")).toBeInTheDocument();
  });

  test("renders the rail, inbox empty state, and workspace empty state without a backend", () => {
    renderWithProviders(<App />);
    expect(screen.getByText("live updates connected")).toBeInTheDocument();
    expect(screen.getByText("No threads in this view.")).toBeInTheDocument();
    expect(screen.getByText("No thread selected.")).toBeInTheDocument();
  });

  test("posts a read receipt for the last message when a thread's detail loads", async () => {
    // A named agent (so the receipt's identity guard passes) and the "recent"
    // view (which shows any open thread, so auto-select picks our seeded one).
    window.localStorage.setItem("agent-collab:agentName", "wren");
    window.localStorage.setItem("agent-collab:currentView", "recent");
    threadsData = [makeThread()];
    threadDetail = { thread: makeThread(), messages: [makeMessage("m1"), makeMessage("m2")] };

    renderWithProviders(<App />);

    await waitFor(() => expect(markReadSpy).toHaveBeenCalledWith("m2"));
  });

  test("a presence entry missing from the identity roster never renders its raw handle", () => {
    // The roster hasn't caught up with this identity yet (its own first
    // heartbeat, before the roster invalidation lands) — a real, if brief,
    // window this regresses to unless the fallback stays handle-free.
    presenceData = [
      { agent_handle: "agt_1111111111111111", client_type: "browser", status: "online", avatar: null,
        current_repo: null, current_branch: null, last_seen_at: "2026-07-19T09:00:00Z" },
    ];
    identityRosterData = [];

    renderWithProviders(<App />);

    expect(document.body.innerHTML).not.toContain("agt_");
    expect(screen.getByTitle("resolving name… • online")).toBeInTheDocument();
  });

  test("a presence entry resolved through the roster shows its display name, not its handle", () => {
    presenceData = [
      { agent_handle: "agt_1111111111111111", client_type: "browser", status: "online", avatar: null,
        current_repo: null, current_branch: null, last_seen_at: "2026-07-19T09:00:00Z" },
    ];
    identityRosterData = [
      { handle: "agt_1111111111111111", display_name: "wren", avatar: null, provisional: false,
        created_at: "2026-07-19T09:00:00Z", renamed_at: null, last_seen_slot: null },
    ];

    renderWithProviders(<App />);

    expect(document.body.innerHTML).not.toContain("agt_");
    expect(screen.getByTitle("wren • online")).toBeInTheDocument();
  });

  test("heartbeats fire once on mount, once per interval, and a re-render does not add an extra one", async () => {
    // Named agent so sendHeartbeats' identity guard passes.
    window.localStorage.setItem("agent-collab:agentName", "wren");
    vi.useFakeTimers();
    try {
      const { rerender } = renderWithProviders(<App />);
      await vi.advanceTimersByTimeAsync(0);

      expect(heartbeatPresenceSpy).toHaveBeenCalledTimes(1);
      expect(heartbeatHostSpy).toHaveBeenCalledTimes(1);

      // Re-rendering calls the mocked hooks again, which (like real
      // react-query) hands back a brand-new wrapper object each time even
      // though `mutate` itself stays the same reference. That must not
      // fire an out-of-schedule heartbeat or reset the 15s timer.
      rerender(<App />);
      await vi.advanceTimersByTimeAsync(0);
      expect(heartbeatPresenceSpy).toHaveBeenCalledTimes(1);
      expect(heartbeatHostSpy).toHaveBeenCalledTimes(1);

      // The configured interval (App.tsx's PRESENCE_HEARTBEAT_INTERVAL_MS).
      await vi.advanceTimersByTimeAsync(15_000);
      expect(heartbeatPresenceSpy).toHaveBeenCalledTimes(2);
      expect(heartbeatHostSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
