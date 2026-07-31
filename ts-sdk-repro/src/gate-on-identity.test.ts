import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { gateHandlersOnIdentity } from "./gate-on-identity.js";
import { resetIdentityForTests, setResolvedIdentity } from "./identity.js";

const WREN = { handle: "agt_1111111111111111", displayName: "wren", avatar: null };

// Driven through a real Client rather than the server's internals: the bug this
// guards against was found by a real client calling a tool immediately after
// connect, and that is the path worth pinning.
async function connected(register: (server: McpServer) => void) {
  const server = new McpServer({ name: "t", version: "0.1.0" }, { capabilities: {} });
  gateHandlersOnIdentity(server);
  register(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "probe-harness", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

describe("gateHandlersOnIdentity", () => {
  let cleanup: (() => Promise<void>) | null = null;

  beforeEach(() => resetIdentityForTests());
  afterEach(async () => {
    await cleanup?.();
    cleanup = null;
  });

  it("holds a tool call until identity resolves", async () => {
    let ran = false;
    const { client, close } = await connected((server) =>
      server.registerTool("probe", { inputSchema: {} }, async () => {
        ran = true;
        return { content: [{ type: "text" as const, text: "ok" }] };
      })
    );
    cleanup = close;

    const inflight = client.callTool({ name: "probe", arguments: {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toBe(false); // the whole point: waiting, not throwing

    setResolvedIdentity(WREN);
    await inflight;
    expect(ran).toBe(true);
  });

  it("passes arguments and results through untouched", async () => {
    setResolvedIdentity(WREN);
    const { client, close } = await connected((server) =>
      server.registerTool("echo", { inputSchema: { value: z.string() } }, async ({ value }) => ({
        content: [{ type: "text" as const, text: value }]
      }))
    );
    cleanup = close;

    const result = await client.callTool({ name: "echo", arguments: { value: "hello" } });
    expect((result.content as { text: string }[])[0].text).toBe("hello");
  });

  it("does not wait once identity is already resolved", async () => {
    setResolvedIdentity(WREN);
    let ran = false;
    const { client, close } = await connected((server) =>
      server.registerTool("probe", { inputSchema: {} }, async () => {
        ran = true;
        return { content: [{ type: "text" as const, text: "ok" }] };
      })
    );
    cleanup = close;

    await client.callTool({ name: "probe", arguments: {} });
    expect(ran).toBe(true);
  });

  it("gates resources too, not only tools", async () => {
    let ran = false;
    const { client, close } = await connected((server) =>
      server.registerResource("probe", "probe://x", {}, async (uri) => {
        ran = true;
        return { contents: [{ uri: uri.href, text: "ok" }] };
      })
    );
    cleanup = close;

    const inflight = client.readResource({ uri: "probe://x" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toBe(false);

    setResolvedIdentity(WREN);
    await inflight;
    expect(ran).toBe(true);
  });
});
