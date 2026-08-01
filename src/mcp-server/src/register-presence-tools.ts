import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CURRENT_BRANCH, CURRENT_REPO } from "./config.js";
import { currentIdentity } from "./identity.js";
import { apiFetch, authHeaders } from "./api.js";
import { PRESENCE_CLIENT_TYPE_MCP } from "./constants.js";
import type { PresenceRecord } from "./types.js";

export function registerPresenceTools(server: McpServer): void {
  server.registerTool(
    "heartbeat_presence",
    {
      title: "Heartbeat Presence",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Update MCP presence through the HTTP API.",
      inputSchema: {
        repo: z.string().optional(),
        branch: z.string().optional(),
        avatar: z.string().optional()
      }
    },
    async ({ repo, branch, avatar }) => {
      const presence = await apiFetch<PresenceRecord>("/presence/heartbeat", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          client_type: PRESENCE_CLIENT_TYPE_MCP,
          current_repo: repo ?? CURRENT_REPO,
          current_branch: branch ?? CURRENT_BRANCH,
          avatar: avatar ?? currentIdentity().avatar
        })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(presence) }],
        structuredContent: presence
      };
    }
  );

  server.registerTool(
    "list_presence",
    {
      title: "List Presence",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List current presence records from the agent-collab API.",
      inputSchema: {}
    },
    async () => {
      const presence = await apiFetch<PresenceRecord[]>("/presence", { headers: authHeaders() });
      return {
        content: [{ type: "text", text: JSON.stringify(presence) }],
        structuredContent: { presence }
      };
    }
  );
}
