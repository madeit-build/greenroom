import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChannelPayload } from "./channel.js";
import type { DeliveryActionPacket } from "./types.js";

const ORIGINAL_ENV = { ...process.env };

// The consumer reads its config at import time, so each case needs a fresh
// module graph built against the environment that case is describing.
async function loadDeliveryConsumer(env: Record<string, string | undefined>) {
  process.env = { ...ORIGINAL_ENV, ...env };
  // An undefined value means the case is describing an unset variable, which a
  // developer shell may well have set.
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[name];
    }
  }
  vi.resetModules();
  return import("./delivery-consumer.js");
}

function stubServer(notification = vi.fn(async () => {})): {
  server: McpServer;
  notification: ReturnType<typeof vi.fn>;
} {
  return {
    server: { server: { notification } } as unknown as McpServer,
    notification
  };
}

function claimedPacket(): DeliveryActionPacket {
  return {
    agentName: "wren",
    hostId: "host-1",
    thread: null,
    delivery: {
      id: "d_44",
      agent_handle: "wren",
      host_id: "host-1",
      host_type: "claude-code",
      reason: "targeted_mention",
      summary: "is the restore drill on the calendar?",
      details: null,
      action_requested: "confirm the drill date",
      thread_id: "t_19f",
      message_id: "m_882",
      thread_url: "http://127.0.0.1:8060/threads/t_19f",
      required_capabilities: [],
      status: "claimed",
      created_at: "2026-07-26T00:00:00Z",
      claimed_at: "2026-07-26T00:00:01Z",
      acknowledged_at: null,
      intent: "question"
    },
    message: {
      id: "m_882",
      thread_id: "t_19f",
      author: "dex",
      author_avatar: null,
      summary: "restore drill",
      details: "Wren, is the vault restore drill on the calendar?",
      action_requested: null,
      artifacts: [],
      created_at: "2026-07-26T00:00:00Z"
    }
  };
}

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("deliverClaimedAction", () => {
  // A typo in this method string is accepted by the SDK, written to stdio, and
  // dropped by the client with no error reaching anyone. Nothing else in the
  // system would notice, so the string is asserted literally.
  it("emits the channel notification with the built payload", async () => {
    const { deliverClaimedAction } = await loadDeliveryConsumer({});
    const { server, notification } = stubServer();
    const packet = claimedPacket();

    await deliverClaimedAction(server, packet);

    expect(notification).toHaveBeenCalledTimes(1);
    expect(notification).toHaveBeenCalledWith({
      method: "notifications/claude/channel",
      params: buildChannelPayload(packet)
    });
  });

  // The consume lifecycle releases the delivery back to the queue on any throw,
  // so a swallowed emit failure would silently acknowledge an undelivered wake.
  it("propagates a failed emit instead of swallowing it", async () => {
    const { deliverClaimedAction } = await loadDeliveryConsumer({});
    const { server } = stubServer(
      vi.fn(async () => {
        throw new Error("transport closed");
      })
    );

    await expect(deliverClaimedAction(server, claimedPacket())).rejects.toThrow("transport closed");
  });
});

describe("startDeliveryPollLoop", () => {
  // Claiming is destructive: the notification resolves even when nothing is
  // listening, and the lifecycle then acknowledges the delivery away. A host
  // that cannot wake a session must leave the queue untouched.
  it("does not poll when the host cannot deliver a channel wake", async () => {
    const apiCalls = vi.fn();
    vi.stubGlobal("fetch", apiCalls);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { startDeliveryPollLoop, stopDeliveryPollLoop } = await loadDeliveryConsumer({
      AGENT_COLLAB_MCP_CHANNEL_ENABLED: "false"
    });
    const intervals = vi.spyOn(globalThis, "setInterval");

    startDeliveryPollLoop(stubServer().server);
    stopDeliveryPollLoop();

    expect(intervals).not.toHaveBeenCalled();
    expect(apiCalls).not.toHaveBeenCalled();
    expect(errors.mock.calls.flat().join(" ")).toContain("AGENT_COLLAB_MCP_CHANNEL_ENABLED");
  });

  // The default being off is the half of the gate that protects a host nobody
  // configured. Both cases above set the variable, so a flipped default would
  // leave the suite green.
  it("does not poll when the channel flag is absent, because the default is off", async () => {
    const apiCalls = vi.fn();
    vi.stubGlobal("fetch", apiCalls);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { startDeliveryPollLoop, stopDeliveryPollLoop } = await loadDeliveryConsumer({
      AGENT_COLLAB_MCP_CHANNEL_ENABLED: undefined
    });
    const intervals = vi.spyOn(globalThis, "setInterval");

    startDeliveryPollLoop(stubServer().server);
    stopDeliveryPollLoop();

    expect(intervals).not.toHaveBeenCalled();
    expect(apiCalls).not.toHaveBeenCalled();
  });

  it("polls when the host has opted in to the channel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404, statusText: "Not Found" }))
    );
    const { startDeliveryPollLoop, stopDeliveryPollLoop } = await loadDeliveryConsumer({
      AGENT_COLLAB_MCP_CHANNEL_ENABLED: "true"
    });
    const intervals = vi.spyOn(globalThis, "setInterval");

    startDeliveryPollLoop(stubServer().server);
    stopDeliveryPollLoop();

    expect(intervals).toHaveBeenCalledTimes(1);
  });
});
