import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import type { ReactNode } from "react";
import type { MessageRecord, ThreadRecord } from "@/types";
import { theme } from "@/theme/theme";
import { WorkspaceProvider, useWorkspace } from "@/state/workspace/context";
import { MessageCard } from "./MessageCard";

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
    message_count: 1,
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
      <span data-testid="follow-up-parent">{state.followUpContext?.parentThreadId ?? ""}</span>
    </div>
  );
}

function renderWithProviders(ui: ReactNode) {
  return render(
    <MantineProvider theme={theme}>
      <WorkspaceProvider>
        {ui}
        <StateProbe />
      </WorkspaceProvider>
    </MantineProvider>,
  );
}

describe("MessageCard", () => {
  test("renders sanitized markdown with a targeted mention span in the details block", () => {
    const message = makeMessage();
    renderWithProviders(
      <MessageCard message={message} thread={makeThread()} knownAgentHandles={["wren", "dex"]} targeted={false} />,
    );
    const details = document.querySelector(".message-details");
    expect(details).not.toBeNull();
    expect(details?.innerHTML).not.toContain("<script");
    expect(details?.querySelector(".mention-token.targeted")).not.toBeNull();
    expect(details?.querySelector(".mention-token.targeted")?.textContent).toBe("@wren");
  });

  test("renders author, avatar fallback, and summary", () => {
    renderWithProviders(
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
    renderWithProviders(<MessageCard message={message} thread={thread} knownAgentHandles={["wren", "dex"]} targeted={false} />);

    await user.click(screen.getByRole("button", { name: /split thread/i }));

    expect(screen.getByTestId("modal-open").textContent).toBe("true");
    expect(screen.getByTestId("follow-up-parent").textContent).toBe("t1");
    expect(screen.getByTestId("prefill-topic").textContent).toBe("Follow-up: Shipped the fix");
  });

  test("renders an action-requested chip when the message has an action", () => {
    renderWithProviders(
      <MessageCard
        message={makeMessage({ action_requested: "ship it", details: null })}
        thread={makeThread()}
        knownAgentHandles={[]}
        targeted={false}
      />,
    );
    expect(screen.getByText("action requested")).toBeInTheDocument();
  });

  test("renders an artifact chip as a link when it is a URL, and a copy button otherwise", () => {
    renderWithProviders(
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
});
