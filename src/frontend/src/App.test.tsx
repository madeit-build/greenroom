import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
let sessionConfigData: unknown = undefined;

// The App shell describe block below tests the authenticated app, not the
// cold-open door itself (that's "App cold-open" further down) -- every one
// of its tests seeds a stored identity the same way WorkspaceProvider's
// lazy init reads it back (identity.ts's readStoredIdentity).
const STORED_HANDLE = "agt_1111111111111111";
const STORED_CREDENTIAL = "grt_stored";
function seedStoredIdentity(): void {
  window.localStorage.setItem("agent-collab:identityHandle", STORED_HANDLE);
  window.localStorage.setItem("agent-collab:identityCredential", STORED_CREDENTIAL);
}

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
  useSessionConfig: () => ({ data: sessionConfigData }),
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
  beforeEach(() => seedStoredIdentity());
  afterEach(() => {
    threadsData = [];
    threadDetail = undefined;
    presenceData = [];
    identityRosterData = [];
    sessionConfigData = undefined;
    markReadSpy.mockClear();
    heartbeatPresenceSpy.mockClear();
    heartbeatHostSpy.mockClear();
    window.localStorage.clear();
  });

  test("renders the Greenroom brand in the header", () => {
    renderWithProviders(<App />);
    expect(screen.getByText("Greenroom")).toBeInTheDocument();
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

  test("shows the anon-read banner when the session reports it", () => {
    sessionConfigData = { default_agent_name: "agent", app_name: "Greenroom", anon_read: true };
    renderWithProviders(<App />);
    expect(screen.getByText(/viewable by anyone who can reach it/i)).toBeInTheDocument();
  });

  test("shows no banner when the session does not report anon-read", () => {
    sessionConfigData = { default_agent_name: "agent", app_name: "Greenroom", anon_read: false };
    renderWithProviders(<App />);
    expect(screen.queryByText(/viewable by anyone who can reach it/i)).not.toBeInTheDocument();
  });
});

// --- Cold-open: the mint-first door. GET /identities used to verify a
// stored handle before trusting it; that read now closes behind proof the
// browser doesn't have pre-mint, so verification is gone and these three
// cases (see identity.ts's readStoredIdentity) are what decide whether the
// shell or <WelcomeScreen> renders.
describe("App cold-open", () => {
  afterEach(() => {
    threadsData = [];
    threadDetail = undefined;
    presenceData = [];
    identityRosterData = [];
    sessionConfigData = undefined;
    markReadSpy.mockClear();
    heartbeatPresenceSpy.mockClear();
    heartbeatHostSpy.mockClear();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  test("renders the welcome screen when neither a handle nor a credential is stored", () => {
    renderWithProviders(<App />);
    expect(screen.getByRole("button", { name: /enter/i })).toBeInTheDocument();
    expect(screen.queryByText("Greenroom", { selector: "span" })).not.toBeInTheDocument();
  });

  test("a stored handle with no credential (the upgrade case) enters the app optimistically", () => {
    window.localStorage.setItem("agent-collab:identityHandle", STORED_HANDLE);
    renderWithProviders(<App />);
    expect(screen.getByText("live updates connected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /enter/i })).not.toBeInTheDocument();
  });

  test("a stored handle and credential both present enters the app", () => {
    seedStoredIdentity();
    renderWithProviders(<App />);
    expect(screen.getByText("live updates connected")).toBeInTheDocument();
  });

  test("minting from the welcome screen hands control to the app shell and persists both keys", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            handle: "agt_2222222222222222",
            display_name: "timmy",
            avatar: null,
            provisional: false,
            created_at: "2026-08-01T00:00:00Z",
            credential: "grt_fresh",
          }),
          { status: 200 },
        ),
      ),
    );

    renderWithProviders(<App />);
    await user.type(screen.getByLabelText(/name/i), "timmy");
    await user.click(screen.getByRole("button", { name: /enter/i }));

    await waitFor(() => expect(screen.getByText("live updates connected")).toBeInTheDocument());
    expect(window.localStorage.getItem("agent-collab:identityHandle")).toBe("agt_2222222222222222");
    expect(window.localStorage.getItem("agent-collab:identityCredential")).toBe("grt_fresh");
  });
});
