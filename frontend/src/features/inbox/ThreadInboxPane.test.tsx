import { describe, expect, test, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { theme } from "@/theme/theme";
import { ThreadInboxPane } from "./ThreadInboxPane";
import type { ThreadRecord } from "@/types";

// jsdom has no ResizeObserver; Mantine's ScrollArea (used by this pane's
// thread list) needs one on mount. Local polyfill, same shape as the
// matchMedia one Phase F added to the shared test/setup.ts.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "T1",
    topic: "Investigate flaky test",
    summary: "The retry job flakes intermittently on CI.",
    created_by: "wren",
    repo: "agent-collab",
    branch: "main",
    tags: [],
    status: "open",
    created_at: "2026-07-18T00:00:00Z",
    updated_at: "2026-07-18T00:00:00Z",
    latest_message_at: "2026-07-18T00:00:00Z",
    last_message_author: "wren",
    message_count: 3,
    has_action_requested: false,
    latest_message_mentions: [],
    latest_message_has_broadcast: false,
    parent_thread_id: null,
    source_message_id: null,
    resolved_at: null,
    resolution_note: null,
    ...overrides,
  };
}

let threads: ThreadRecord[] = [];
const dispatch = vi.fn();
const selectThread = vi.fn();
let workspaceState = {
  currentView: "recent" as const,
  searchQuery: "",
  repoFilter: "",
  branchFilter: "",
  filtersExpanded: false,
  currentThreadId: null as string | null,
  unread: {} as Record<string, number>,
  agentName: "dex",
};

vi.mock("@/lib/api/queries", () => ({
  useThreads: () => ({ data: threads, isLoading: false, error: null }),
}));

vi.mock("@/state/workspace/context", () => ({
  useWorkspace: () => ({ state: workspaceState, dispatch }),
  useSelectThread: () => selectThread,
}));

function renderPane() {
  return render(
    <MantineProvider theme={theme}>
      <ThreadInboxPane />
    </MantineProvider>,
  );
}

beforeEach(() => {
  dispatch.mockClear();
  selectThread.mockClear();
  threads = [];
  workspaceState = {
    currentView: "recent",
    searchQuery: "",
    repoFilter: "",
    branchFilter: "",
    filtersExpanded: false,
    currentThreadId: null,
    unread: {},
    agentName: "dex",
  };
});

describe("ThreadInboxPane", () => {
  test("renders a card for each thread in the current view", () => {
    threads = [makeThread({ id: "T1", topic: "First topic" }), makeThread({ id: "T2", topic: "Second topic" })];
    renderPane();
    expect(screen.getByText("First topic")).toBeInTheDocument();
    expect(screen.getByText("Second topic")).toBeInTheDocument();
  });

  test("shows the unread count badge for a thread with unread messages", () => {
    threads = [makeThread({ id: "T1" })];
    workspaceState = { ...workspaceState, unread: { T1: 2 } };
    renderPane();
    expect(screen.getByText("2 new")).toBeInTheDocument();
  });

  test("calls useSelectThread's setter with the thread id on click", async () => {
    const user = userEvent.setup();
    threads = [makeThread({ id: "T1", topic: "Click me" })];
    renderPane();
    await user.click(screen.getByText("Click me"));
    expect(selectThread).toHaveBeenCalledWith("T1");
  });

  test("shows the empty state when there are no threads in view", () => {
    threads = [];
    renderPane();
    expect(screen.getByText("No threads in this view.")).toBeInTheDocument();
  });

  test("typing in the search field does not dispatch SET_SEARCH_QUERY until Enter", async () => {
    const user = userEvent.setup();
    threads = [];
    renderPane();
    await user.type(screen.getByPlaceholderText("Search threads..."), "x");
    expect(dispatch).not.toHaveBeenCalledWith({ type: "SET_SEARCH_QUERY", value: "x" });
  });

  test("pressing Enter in the search field commits SET_SEARCH_QUERY", async () => {
    const user = userEvent.setup();
    threads = [];
    renderPane();
    await user.type(screen.getByPlaceholderText("Search threads..."), "x{Enter}");
    expect(dispatch).toHaveBeenCalledWith({ type: "SET_SEARCH_QUERY", value: "x" });
  });

  test("Reset is not rendered when no filter is active", () => {
    threads = [];
    renderPane();
    expect(screen.queryByText("Reset")).not.toBeInTheDocument();
  });

  test("Reset appears when a filter is active and clears all three on click", async () => {
    const user = userEvent.setup();
    threads = [];
    workspaceState = { ...workspaceState, searchQuery: "abc" };
    renderPane();
    expect(screen.getByText("Reset")).toBeInTheDocument();
    await user.click(screen.getByText("Reset"));
    expect(dispatch).toHaveBeenCalledWith({ type: "SET_SEARCH_QUERY", value: "" });
    expect(dispatch).toHaveBeenCalledWith({ type: "SET_REPO_FILTER", value: "" });
    expect(dispatch).toHaveBeenCalledWith({ type: "SET_BRANCH_FILTER", value: "" });
  });
});
