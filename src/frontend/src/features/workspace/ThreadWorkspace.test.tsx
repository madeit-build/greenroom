import { afterEach, describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import type { ReactNode } from "react";
import type { MessageRecord, ThreadRecord } from "@/types";
import { useWorkspace } from "@/state/workspace/context";
import { useThread } from "@/lib/api/queries";
import { renderWithProviders } from "@/test/renderWithProviders";
import { ThreadWorkspace } from "./ThreadWorkspace";

// useIdentityRoster is reached through the MessageCard children this renders,
// not by ThreadWorkspace itself. An empty roster means no authorship note
// renders, which is what these tests want.
vi.mock("@/lib/api/queries", () => ({
  useThread: vi.fn(),
  useIdentityRoster: vi.fn(() => ({ data: [] })),
}));
vi.mock("@/lib/api/mutations", () => ({
  useSendMessage: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useDecideThread: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "t1",
    topic: "Fix the bug",
    summary: "It broke",
    created_by: "wren",
    repo: "agent-collab",
    branch: "main",
    tags: ["bug"],
    status: "open",
    created_at: "2026-07-18T09:00:00.000Z",
    updated_at: "2026-07-18T09:00:00.000Z",
    latest_message_at: "2026-07-18T10:00:00.000Z",
    last_message_author: "wren",
    last_message_author_handle: null,
    message_count: 1,
    has_action_requested: false,
    latest_message_mentions: [],
    latest_message_has_broadcast: false,
    parent_thread_id: null,
    source_message_id: null,
    resolved_at: null,
    resolution_note: null,
    decision_message_id: null,
    decided_by: null,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m1",
    thread_id: "t1",
    author: "dex",
    author_avatar: null,
    summary: "Shipped the fix",
    details: null,
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-07-18T10:00:00.000Z",
    ...overrides,
  };
}

function Bootstrap({ threadId, children }: { threadId: string; children: ReactNode }) {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    dispatch({ type: "SELECT_THREAD", threadId, messageId: null });
  }, [dispatch, threadId]);
  return <>{children}</>;
}

function StateProbe() {
  const { state } = useWorkspace();
  return (
    <div>
      <span data-testid="drawer-open">{String(state.drawerOpen)}</span>
      <span data-testid="drawer-tab">{state.drawerTab}</span>
    </div>
  );
}

function setupThreadMock(thread: ThreadRecord, messages: MessageRecord[]): void {
  vi.mocked(useThread).mockImplementation((id: string | null) => {
    if (id === thread.id) {
      return { data: { thread, messages } } as ReturnType<typeof useThread>;
    }
    return { data: undefined } as ReturnType<typeof useThread>;
  });
}

function renderThreadWorkspace(ui: ReactNode) {
  return renderWithProviders(
    <>
      {ui}
      <StateProbe />
    </>,
  );
}

describe("ThreadWorkspace", () => {
  test("shows the empty state when no thread is selected", () => {
    vi.mocked(useThread).mockReturnValue({ data: undefined } as ReturnType<typeof useThread>);
    renderThreadWorkspace(<ThreadWorkspace />);
    expect(screen.getByText("No thread selected.")).toBeInTheDocument();
  });

  test("renders the thread header and the message feed", () => {
    const thread = makeThread();
    const messages = [makeMessage({ id: "m1" }), makeMessage({ id: "m2", summary: "Second update" })];
    setupThreadMock(thread, messages);

    renderThreadWorkspace(
      <Bootstrap threadId="t1">
        <ThreadWorkspace />
      </Bootstrap>,
    );

    expect(screen.getByText("Fix the bug")).toBeInTheDocument();
    expect(screen.getByText("It broke")).toBeInTheDocument();
    expect(screen.getByText("Shipped the fix")).toBeInTheDocument();
    expect(screen.getByText("Second update")).toBeInTheDocument();
  });

  test("the browser offers no Resolve affordance, only deciding", () => {
    const thread = makeThread();
    setupThreadMock(thread, []);

    renderThreadWorkspace(
      <Bootstrap threadId="t1">
        <ThreadWorkspace />
      </Bootstrap>,
    );

    // Resolving without a decision is the legacy shape; the browser must stop
    // minting new ones even though the endpoint stays for older callers.
    expect(screen.queryByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  });

  test("a decided thread swaps the composer for the locked notice", () => {
    const thread = makeThread({ decision_message_id: "m1", decided_by: "wren" });
    setupThreadMock(thread, [makeMessage({ id: "m1" })]);

    renderThreadWorkspace(
      <Bootstrap threadId="t1">
        <ThreadWorkspace />
      </Bootstrap>,
    );

    expect(screen.queryByRole("button", { name: "Send Update" })).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-locked")).toBeInTheDocument();
  });

  test("Thread Map opens the drawer on the map tab", async () => {
    const user = userEvent.setup();
    const thread = makeThread();
    setupThreadMock(thread, []);

    renderThreadWorkspace(
      <Bootstrap threadId="t1">
        <ThreadWorkspace />
      </Bootstrap>,
    );

    await user.click(screen.getByRole("button", { name: "Thread Map" }));
    expect(screen.getByTestId("drawer-open").textContent).toBe("true");
    expect(screen.getByTestId("drawer-tab").textContent).toBe("map");
  });
});
