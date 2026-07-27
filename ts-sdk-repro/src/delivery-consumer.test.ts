import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };

// The consumer reads its config at import time, so each case needs a fresh
// module graph built against the environment that case is describing.
async function loadDeliveryConsumer(env: Record<string, string>) {
  process.env = { ...ORIGINAL_ENV, ...env };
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

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
