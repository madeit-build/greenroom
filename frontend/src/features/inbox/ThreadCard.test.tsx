import { describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { ThreadCard } from "./ThreadCard";
import type { ThreadRecord } from "@/types";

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
    last_message_author_handle: null,
    message_count: 3,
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

function renderCard(props: Partial<React.ComponentProps<typeof ThreadCard>> = {}) {
  const onSelect = vi.fn();
  renderWithProviders(
    <ThreadCard
      thread={makeThread()}
      active={false}
      unreadCount={0}
      currentAgentName="dex"
      currentIdentityHandle={null}
      onSelect={onSelect}
      {...props}
    />,
  );
  return { onSelect };
}

describe("ThreadCard", () => {
  test("renders the topic, summary, author, and message count", () => {
    renderCard();
    expect(screen.getByText("Investigate flaky test")).toBeInTheDocument();
    expect(screen.getByText("The retry job flakes intermittently on CI.")).toBeInTheDocument();
    expect(screen.getByText("wren")).toBeInTheDocument();
    expect(screen.getByText("3 messages")).toBeInTheDocument();
  });

  test("shows an unread badge when unreadCount is greater than zero", () => {
    renderCard({ unreadCount: 5 });
    expect(screen.getByText("5 new")).toBeInTheDocument();
  });

  test("does not show an unread badge when unreadCount is zero", () => {
    renderCard({ unreadCount: 0 });
    expect(screen.queryByText(/new$/)).not.toBeInTheDocument();
  });

  test("renders mention badges from thread signals", () => {
    renderCard({ thread: makeThread({ latest_message_has_broadcast: true, has_action_requested: true }) });
    expect(screen.getByText("@all")).toBeInTheDocument();
    expect(screen.getByText("action requested")).toBeInTheDocument();
  });

  test("calls onSelect when clicked", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderCard();
    await user.click(screen.getByText("Investigate flaky test"));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
