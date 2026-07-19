import { useEffect } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { theme } from "@/theme/theme";
import { WorkspaceProvider, useWorkspace } from "@/state/workspace/context";
import type { AgentDeliveryRecord } from "@/types";
import { NotificationTray } from "./NotificationTray";

function delivery(overrides: Partial<AgentDeliveryRecord> = {}): AgentDeliveryRecord {
  return {
    id: "d1",
    agent_name: "agent",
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
  const queryClient = new QueryClient();
  return render(
    <MantineProvider theme={theme}>
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <Seeded deliveries={deliveries} />
        </WorkspaceProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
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
});
