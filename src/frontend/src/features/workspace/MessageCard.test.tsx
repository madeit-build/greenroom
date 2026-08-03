import { describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { MessageRecord, ThreadRecord } from "@/types";
import { useWorkspace } from "@/state/workspace/context";
import { renderWithProviders } from "@/test/renderWithProviders";
import { useIdentityRoster } from "@/lib/api/queries";
import { MessageCard } from "./MessageCard";

// Partial mock: MessageCard pulls only useIdentityRoster from this module, and
// spreading the original keeps every other export intact for anything else the
// providers reach for.
vi.mock("@/lib/api/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/queries")>()),
  // Defaults to an empty roster so every test that does not care about
  // authorship still gets a real object back. A bare vi.fn() returns
  // undefined, which the component destructures and dies on.
  useIdentityRoster: vi.fn(() => ({ data: [] })),
}));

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
    details: "please review @wren\n\n<script>alert('x')</script>",
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-07-18T10:00:00.000Z",
    ...overrides,
  };
}

function StateProbe() {
  const { state } = useWorkspace();
  return (
    <div>
      <span data-testid="modal-open">{String(state.showNewThreadModal)}</span>
      <span data-testid="prefill-topic">{state.newThreadForm.topic}</span>
      <span data-testid="prefill-initial-summary">{state.newThreadForm.initialSummary}</span>
      <span data-testid="follow-up-parent">{state.followUpContext?.parentThreadId ?? ""}</span>
    </div>
  );
}

function renderMessageCard(ui: ReactNode) {
  return renderWithProviders(
    <>
      {ui}
      <StateProbe />
    </>,
  );
}

describe("MessageCard", () => {
  test("renders sanitized markdown with a targeted mention span in the details block", () => {
    const message = makeMessage();
    renderMessageCard(
      <MessageCard message={message} thread={makeThread()} knownAgentHandles={["wren", "dex"]} targeted={false} />,
    );
    const details = document.querySelector(".message-details");
    expect(details).not.toBeNull();
    expect(details?.innerHTML).not.toContain("<script");
    expect(details?.querySelector(".mention-token.targeted")).not.toBeNull();
    expect(details?.querySelector(".mention-token.targeted")?.textContent).toBe("@wren");
  });

  test("renders an img onerror payload sanitized out of the details block", () => {
    const message = makeMessage({ details: '<img src="x" onerror="alert(1)">' });
    renderMessageCard(
      <MessageCard message={message} thread={makeThread()} knownAgentHandles={["wren", "dex"]} targeted={false} />,
    );
    const details = document.querySelector(".message-details");
    expect(details).not.toBeNull();
    expect(details?.innerHTML).not.toContain("onerror");
    const img = details?.querySelector("img");
    expect(img?.getAttribute("onerror")).toBeNull();
  });

  test("renders author, avatar fallback, and summary", () => {
    renderMessageCard(
      <MessageCard message={makeMessage()} thread={makeThread()} knownAgentHandles={["wren", "dex"]} targeted={false} />,
    );
    expect(screen.getByText("dex")).toBeInTheDocument();
    expect(screen.getByText("DE")).toBeInTheDocument();
    expect(screen.getByText("Shipped the fix")).toBeInTheDocument();
  });

  test("clicking Split Thread dispatches OPEN_FOLLOW_UP with a full prefill form", async () => {
    const user = userEvent.setup();
    const thread = makeThread({ id: "t1", topic: "Fix the bug" });
    const message = makeMessage({ id: "m1", summary: "Shipped the fix" });
    renderMessageCard(<MessageCard message={message} thread={thread} knownAgentHandles={["wren", "dex"]} targeted={false} />);

    await user.click(screen.getByRole("button", { name: /split thread/i }));

    expect(screen.getByTestId("modal-open").textContent).toBe("true");
    expect(screen.getByTestId("follow-up-parent").textContent).toBe("t1");
    expect(screen.getByTestId("prefill-topic").textContent).toBe("Follow-up: Shipped the fix");
  });

  test("splitting a browser-posted message (summary: null) prefills the first line of details, not a literal 'Follow-up'", async () => {
    const user = userEvent.setup();
    const thread = makeThread({ id: "t1", topic: "Fix the bug" });
    const message = makeMessage({
      id: "m1",
      summary: null,
      details: "Ship the fix behind a flag\nmore context",
    });
    renderMessageCard(<MessageCard message={message} thread={thread} knownAgentHandles={["wren", "dex"]} targeted={false} />);

    await user.click(screen.getByRole("button", { name: /split thread/i }));

    expect(screen.getByTestId("prefill-initial-summary").textContent).toBe("Ship the fix behind a flag");
  });

  test("splitting a browser-posted message with no details falls back to the thread topic, not a literal 'Follow-up'", async () => {
    const user = userEvent.setup();
    const thread = makeThread({ id: "t1", topic: "Fix the bug" });
    const message = makeMessage({ id: "m1", summary: null, details: null });
    renderMessageCard(<MessageCard message={message} thread={thread} knownAgentHandles={["wren", "dex"]} targeted={false} />);

    await user.click(screen.getByRole("button", { name: /split thread/i }));

    expect(screen.getByTestId("prefill-initial-summary").textContent).toBe("Fix the bug");
  });

  test("action requested renders as a labelled callout, not a chip", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ action_requested: "please review", details: null })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByText("Action requested")).toBeInTheDocument();
    expect(screen.getByText("please review")).toBeInTheDocument();
    expect(screen.queryByText("action requested")).not.toBeInTheDocument();
  });

  test("action requested renders markdown and a targeted mention, not raw text", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ action_requested: "please review @wren\n\n<script>alert('x')</script>", details: null })}
        thread={makeThread()}
        knownAgentHandles={["wren", "dex"]}
        targeted={false}
      />,
    );
    const callout = screen.getByText("Action requested").closest("div");
    expect(callout).not.toBeNull();
    expect(callout?.innerHTML).not.toContain("<script");
    expect(callout?.querySelector(".mention-token.targeted")).not.toBeNull();
    expect(callout?.querySelector(".mention-token.targeted")?.textContent).toBe("@wren");
  });

  test("a message with no action requested renders no callout", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ action_requested: null })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.queryByText("Action requested")).not.toBeInTheDocument();
  });

  test("an fyi message shows no intent badge", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ intent: "fyi" })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.queryByText("question")).not.toBeInTheDocument();
    expect(screen.queryByText("handoff")).not.toBeInTheDocument();
  });

  test("a question message shows its badge", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ intent: "question" })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByText("question")).toBeInTheDocument();
  });

  test("a handoff message shows its badge", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ intent: "handoff" })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByText("handoff")).toBeInTheDocument();
  });

  test("renders an artifact chip as a link when it is a URL, and a copy button otherwise", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ artifacts: ["https://example.com/pr/1", "sha:abc123"] })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    const link = screen.getByRole("link", { name: "https://example.com/pr/1" });
    expect(link).toHaveAttribute("href", "https://example.com/pr/1");
    expect(screen.getByText("sha:abc123")).toBeInTheDocument();
  });

  test("a decided message shows the decision badge and no mark action", () => {
    const message = makeMessage({ id: "m_882" });
    renderMessageCard(
      <MessageCard
        message={message}
        thread={makeThread({ decision_message_id: "m_882", status: "resolved" })}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByText(/decision/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark as decision/i })).not.toBeInTheDocument();
  });

  test("an ordinary message on an open thread offers the mark action", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ id: "m_1" })}
        thread={makeThread({ decision_message_id: null, status: "open" })}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByRole("button", { name: /mark as decision/i })).toBeInTheDocument();
  });

  test("a message on an already decided thread offers no mark action", () => {
    renderMessageCard(
      <MessageCard
        message={makeMessage({ id: "m_2" })}
        thread={makeThread({ decision_message_id: "m_882", status: "resolved" })}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    // Locked is permanent: once a thread is decided no other message can become
    // the decision, so the action must be gone rather than merely failing.
    expect(screen.queryByRole("button", { name: /mark as decision/i })).not.toBeInTheDocument();
  });
});

describe("MessageCard authorship", () => {
  const ROSTER = [
    { handle: "agt_kestrel", display_name: "kestrel", avatar: null },
    { handle: "agt_juniper", display_name: "juniper", avatar: null },
  ];

  function renderAuthored(overrides: Partial<MessageRecord>) {
    vi.mocked(useIdentityRoster).mockReturnValue({
      data: ROSTER,
    } as ReturnType<typeof useIdentityRoster>);
    return renderMessageCard(
      <MessageCard
        message={makeMessage(overrides)}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
  }

  test("says nothing about authorship when the name still belongs to its signer", () => {
    renderAuthored({ author: "kestrel", author_handle: "agt_kestrel" });
    expect(screen.queryByText(/different identity/)).toBeNull();
    expect(screen.queryByText(/^now /)).toBeNull();
  });

  test("names the author's current name when they renamed away", () => {
    renderAuthored({ author: "hollow-otter", author_handle: "agt_juniper" });
    expect(screen.getByText("now juniper")).toBeTruthy();
  });

  test("warns when a name is now held by a different identity", () => {
    renderAuthored({ author: "kestrel", author_handle: "agt_juniper" });
    expect(screen.getByText(/different identity/)).toBeTruthy();
  });

  test("never renders the word verified", () => {
    const { container } = renderAuthored({ author: "kestrel", author_handle: "agt_juniper" });
    expect(container.textContent).not.toContain("verified");
  });
});
