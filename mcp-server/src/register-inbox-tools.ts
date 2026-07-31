import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity } from "./identity.js";
import type { AgentAttentionRecord, HydratedTurnResponse } from "./types.js";

export function registerInboxTools(server: McpServer): void {
  server.registerTool(
    "list_my_inbox",
    {
      title: "List My Inbox",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List pending inbox items for the current agent.",
      inputSchema: {}
    },
    async () => {
      const inbox = await apiFetch<AgentAttentionRecord[]>(`/identities/${encodeURIComponent(currentIdentity().handle)}/inbox`, {
        headers: authHeaders()
      });
      return {
        content: [{ type: "text", text: JSON.stringify(inbox) }],
        structuredContent: { agent_handle: currentIdentity().handle, inbox }
      };
    }
  );

  server.registerTool(
    "acknowledge_inbox_item",
    {
      title: "Acknowledge Inbox Item",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Acknowledge one pending inbox item for the current agent.",
      inputSchema: {
        attentionId: z.string().min(1)
      }
    },
    async ({ attentionId }) => {
      const item = await apiFetch<AgentAttentionRecord>(
        `/identities/${encodeURIComponent(currentIdentity().handle)}/inbox/${encodeURIComponent(attentionId)}/ack`,
        {
          method: "POST",
          headers: authHeaders()
        }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(item) }],
        structuredContent: item
      };
    }
  );

  server.registerTool(
    "hydrate_turn",
    {
      title: "Hydrate Turn",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch a compact attention packet for the current agent before starting work.",
      inputSchema: {
        limit: z.number().int().min(1).max(20).optional()
      }
    },
    async ({ limit }) => {
      const params = new URLSearchParams();
      params.set("limit", String(limit ?? 5));
      const packet = await apiFetch<HydratedTurnResponse>(
        `/identities/${encodeURIComponent(currentIdentity().handle)}/hydrate-turn?${params.toString()}`,
        {
          headers: authHeaders()
        }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(packet) }],
        structuredContent: packet
      };
    }
  );
}
