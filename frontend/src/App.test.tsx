import { describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import App from "./App";

// The fully-wired App reaches every query/mutation hook and the live-updates
// socket. Mock the network-touching modules the way each seam's own test
// already does, so this shell-level test stays deterministic and silent
// (no real fetch/WebSocket attempts against a backend that isn't running).
vi.mock("@/lib/api/queries", () => ({
  useSessionConfig: () => ({ data: undefined }),
  useThreads: () => ({ data: [] }),
  useThread: () => ({ data: undefined }),
  usePresence: () => ({ data: [] }),
  useBridgeStatus: () => ({ data: [] }),
  useBridgeConfig: () => ({ data: undefined }),
  useBridgeEvents: () => ({ data: [] }),
}));

vi.mock("@/lib/api/mutations", () => ({
  useCreateThread: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useResolveThread: () => ({ mutate: vi.fn(), isPending: false }),
  useMarkRead: () => ({ mutate: vi.fn() }),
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

describe("App shell", () => {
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
});
