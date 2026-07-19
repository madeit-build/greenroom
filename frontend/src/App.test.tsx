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

// The fully-wired App reaches every query/mutation hook and the live-updates
// socket. Mock the network-touching modules the way each seam's own test
// already does, so this shell-level test stays deterministic and silent
// (no real fetch/WebSocket attempts against a backend that isn't running).
vi.mock("@/lib/api/queries", () => ({
  useSessionConfig: () => ({ data: undefined }),
  useThreads: () => ({ data: threadsData }),
  useThread: () => ({ data: threadDetail }),
  usePresence: () => ({ data: [] }),
  useBridgeStatus: () => ({ data: [] }),
  useBridgeConfig: () => ({ data: undefined }),
  useBridgeEvents: () => ({ data: [] }),
}));

vi.mock("@/lib/api/mutations", () => ({
  useCreateThread: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useResolveThread: () => ({ mutate: vi.fn(), isPending: false }),
  useMarkRead: () => ({ mutate: markReadSpy }),
  useSaveBridgeConfig: () => ({ mutate: vi.fn(), isPending: false }),
  useHeartbeatPresence: () => ({ mutate: vi.fn() }),
  useHeartbeatHost: () => ({ mutate: vi.fn() }),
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
    markReadSpy.mockClear();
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
});
