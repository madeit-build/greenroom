import { describe, expect, test, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import type { BridgeEventRecord, BridgeRuntimeConfigRecord, BridgeStatusRecord } from "@/types";
import { BridgePanel } from "./BridgePanel";

const status: BridgeStatusRecord = {
  agent_name: "agent",
  status: "idle",
  websocket_url: "ws://localhost/ws",
  app_base_url: "http://localhost",
  event_log_path: "/tmp/events.log",
  config_path: "/tmp/config.json",
  state_path: "/tmp/state.json",
  notify_mode: "auto",
  poke_mode: "off",
  notification_cooldown_ms: 60000,
  poke_cooldown_ms: 60000,
  direct_mention_names: ["agent"],
  last_seen_at: "2026-07-18T00:00:00.000Z",
  last_event_at: null,
  last_event_type: null,
  last_signal: null,
  last_reason: "waiting",
  last_title: null,
  last_poke_delivery_status: null,
  last_thread_url: null,
  error: null,
};

const config: BridgeRuntimeConfigRecord = {
  agent_name: "agent",
  notify_mode: "auto",
  poke_mode: "off",
  notification_cooldown_ms: 60000,
  poke_cooldown_ms: 60000,
  direct_mention_names: ["agent"],
  config_path: "/tmp/config.json",
  updated_at: "2026-07-18T00:00:00.000Z",
};

const event: BridgeEventRecord = {
  recorded_at: "2026-07-18T00:05:00.000Z",
  agent_name: "agent",
  event_type: "notification",
  signal: "mention",
  reason: "direct mention",
  should_notify: true,
  should_poke: false,
  poke_delivery_status: "skipped",
  title: "New mention",
  body: "@agent please look",
  thread_id: "T1",
  message_id: "M1",
  thread_url: null,
};

function renderPanel() {
  return renderWithProviders(<BridgePanel />);
}

describe("BridgePanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // The test env's localStorage is file-backed (see vite.config.ts) and
    // survives across runs, unlike jsdom's normal in-memory Storage.
    window.localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.startsWith("/bridge/status")) {
          return new Response(JSON.stringify([status]), { status: 200 });
        }
        if (url.startsWith("/bridge/config") && init?.method === "PUT") {
          const body = JSON.parse(init.body as string) as BridgeRuntimeConfigRecord;
          return new Response(JSON.stringify({ ...body, updated_at: "2026-07-18T01:00:00.000Z" }), { status: 200 });
        }
        if (url.startsWith("/bridge/config")) {
          return new Response(JSON.stringify(config), { status: 200 });
        }
        if (url.startsWith("/bridge/events")) {
          return new Response(JSON.stringify([event]), { status: 200 });
        }
        return new Response("{}", { status: 200 });
      }),
    );
  });

  test("renders observed bridge agents from useBridgeStatus", async () => {
    renderPanel();
    await screen.findByText("idle");
    expect(screen.getAllByText("@agent").length).toBeGreaterThan(0);
    expect(screen.getByText("idle")).toBeInTheDocument();
  });

  test("renders recent bridge events from useBridgeEvents", async () => {
    renderPanel();
    expect(await screen.findByText("New mention")).toBeInTheDocument();
    expect(screen.getByText("@agent please look")).toBeInTheDocument();
  });

  test("editing the draft and saving calls useSaveBridgeConfig with the edited config", async () => {
    const user = userEvent.setup();
    renderPanel();

    const aliasesInput = await screen.findByLabelText(/mention aliases/i);
    // A single change event (paste-like), not keystroke-by-keystroke: this
    // field's onChange re-derives its own display value from the parsed
    // array on every keystroke (matching the Vue original), which drops
    // separators typed one character at a time.
    fireEvent.change(aliasesInput, { target: { value: "agent, reviewer" } });

    await user.click(screen.getByRole("button", { name: /save bridge settings/i }));

    await waitFor(() => {
      const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
      const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
      expect(putCall).toBeDefined();
      const body = JSON.parse((putCall as [string, RequestInit])[1].body as string);
      expect(body.direct_mention_names).toEqual(["agent", "reviewer"]);
    });
  });
});
