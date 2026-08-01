import { useEffect } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { useWorkspace } from "@/state/workspace/context";
import type { AgentDeliveryRecord } from "@/types";
import { NotificationTray } from "./NotificationTray";

function delivery(overrides: Partial<AgentDeliveryRecord> = {}): AgentDeliveryRecord {
  return {
    id: "d1",
    agent_handle: "agt_1111111111111111",
    host_id: "browser-1",
    host_type: "browser",
    reason: "mention",
    summary: "New delivery",
    details: "Some detail",
    action_requested: null,
    thread_id: "T1",
    message_id: "M1",
    thread_url: null,
    required_capabilities: [],
    intent: "fyi",
    sender_display_name: null,
    status: "pending",
    created_at: "2026-07-18T00:00:00.000Z",
    claimed_at: null,
    acknowledged_at: null,
    ...overrides,
  };
}

function Debug() {
  const { state } = useWorkspace();
  return <div data-testid="current-thread">{state.currentThreadId ?? ""}</div>;
}

function Seeded({ deliveries }: { deliveries: AgentDeliveryRecord[] }) {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    deliveries.forEach((item) => dispatch({ type: "PUSH_BROWSER_NOTIFICATION", delivery: item }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <NotificationTray />
      <Debug />
    </>
  );
}

function renderTray(deliveries: AgentDeliveryRecord[]) {
  return renderWithProviders(<Seeded deliveries={deliveries} />);
}

describe("NotificationTray", () => {
  beforeEach(() => window.localStorage.clear());

  test("renders nothing when there are no notifications", () => {
    renderTray([]);
    expect(screen.queryByText("New delivery")).not.toBeInTheDocument();
  });

  test("renders a card per delivery with summary and detail fallback text", () => {
    renderTray([
      delivery({ id: "d1", summary: "First", details: "First detail" }),
      delivery({ id: "d2", summary: "", details: "", action_requested: "please act" }),
    ]);
    expect(screen.getByText("First")).toBeInTheDocument();
    expect(screen.getByText("First detail")).toBeInTheDocument();
    expect(screen.getByText("New agent-collab delivery")).toBeInTheDocument();
    expect(screen.getByText("please act")).toBeInTheDocument();
  });

  test("labels the open button by whether the delivery targets a specific message", () => {
    renderTray([
      delivery({ id: "d1", message_id: "M1" }),
      delivery({ id: "d2", message_id: null, summary: "No message target" }),
    ]);
    expect(screen.getByRole("button", { name: "Open message" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open thread" })).toBeInTheDocument();
  });

  test("Dismiss removes the notification", async () => {
    const user = userEvent.setup();
    renderTray([delivery({ id: "d1", summary: "Dismiss me" })]);
    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByText("Dismiss me")).not.toBeInTheDocument();
  });

  test("Open dismisses the notification and selects its thread", async () => {
    const user = userEvent.setup();
    renderTray([delivery({ id: "d1", thread_id: "T9", message_id: "M9", summary: "Open me" })]);
    await user.click(screen.getByRole("button", { name: /open message/i }));
    expect(screen.queryByText("Open me")).not.toBeInTheDocument();
    expect(screen.getByTestId("current-thread")).toHaveTextContent("T9");
  });

  test("an fyi delivery shows no intent badge", () => {
    renderTray([delivery({ id: "d1", intent: "fyi", summary: "Just an fyi" })]);
    expect(screen.queryByText("question")).not.toBeInTheDocument();
    expect(screen.queryByText("handoff")).not.toBeInTheDocument();
  });

  test("a handoff delivery shows its intent badge beside the headline", () => {
    renderTray([delivery({ id: "d1", intent: "handoff", summary: "Over to you" })]);
    expect(screen.getByText("Over to you")).toBeInTheDocument();
    expect(screen.getByText("handoff")).toBeInTheDocument();
  });

  test("a delivery with a sender shows who it is from", () => {
    renderTray([delivery({ id: "d1", sender_display_name: "wren" })]);
    expect(screen.getByText(/from wren/i)).toBeInTheDocument();
  });
});
