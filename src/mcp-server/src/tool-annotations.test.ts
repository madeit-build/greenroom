import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { registerClaimTools } from "./register-claim-tools.js";
import { registerCoreTools } from "./register-core-tools.js";
import { registerHostDeliveryTools } from "./register-host-delivery-tools.js";
import { registerIdentityTools } from "./register-identity-tools.js";
import { registerInboxTools } from "./register-inbox-tools.js";
import { registerPresenceTools } from "./register-presence-tools.js";
import { registerThreadTools } from "./register-thread-tools.js";

// Every tool this server exposes must carry behaviour annotations. Clients use
// readOnlyHint and destructiveHint to decide how loudly to ask a human before
// running a tool, and the MCP default for an unannotated write tool is
// "assume destructive" -- so a missing annotation is not neutral, it is wrong
// in one direction or the other. This test exists so the thirty-third tool
// cannot ship without one.
//
// Registration is exercised through a real Client so what is asserted is what
// a connected client actually sees, not the server's internals.
async function listAllTools() {
  const server = new McpServer({ name: "t", version: "0.1.0" }, { capabilities: {} });
  registerCoreTools(server);
  registerThreadTools(server);
  registerClaimTools(server);
  registerPresenceTools(server);
  registerInboxTools(server);
  registerHostDeliveryTools(server);
  registerIdentityTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "annotations-harness", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  return {
    tools,
    close: async () => {
      await client.close();
      await server.close();
    }
  };
}

describe("tool annotations", () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    await cleanup?.();
    cleanup = null;
  });

  it("every registered tool declares its behaviour annotations", async () => {
    const { tools, close } = await listAllTools();
    cleanup = close;

    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.annotations, `${tool.name} has no annotations`).toBeDefined();
      const annotations = tool.annotations!;
      // openWorldHint is explicit everywhere: these tools talk to one known
      // backend, never an open set of external services.
      expect(annotations.openWorldHint, `${tool.name} openWorldHint`).toBe(false);
      expect(typeof annotations.readOnlyHint, `${tool.name} readOnlyHint`).toBe("boolean");
      if (annotations.readOnlyHint === false) {
        // A write tool must say whether it is destructive rather than inherit
        // the spec default silently.
        expect(typeof annotations.destructiveHint, `${tool.name} destructiveHint`).toBe("boolean");
      }
    }
  });

  it("the terminal and locking operations are the ones marked destructive", async () => {
    const { tools, close } = await listAllTools();
    cleanup = close;

    const destructive = tools
      .filter((tool) => tool.annotations?.destructiveHint === true)
      .map((tool) => tool.name)
      .sort();
    // Acks are terminal, deciding/resolving locks a thread, and choose_identity
    // can permanently adopt a dormant identity's inbox. Claims are deliberately
    // NOT here: a claim is reversible via release_delivery.
    expect(destructive).toEqual([
      "acknowledge_current_host_delivery",
      "acknowledge_delivery",
      "acknowledge_inbox_item",
      "choose_identity",
      "decide_thread",
      "resolve_thread"
    ]);
  });
});
