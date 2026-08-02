import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { apiFetch, authHeaders } from "./api.js";
import { buildStatusPayload, currentHostId, fetchCurrentHostDeliveries, firstTemplateParam } from "./helpers.js";
import { currentIdentity } from "./identity.js";
import type { HostRegistrationRecord, HydratedTurnResponse, PresenceRecord, ThreadDetail } from "./types.js";

export function registerResources(server: McpServer): void {
  server.registerResource(
    "status",
    "status://agent-collab",
    {
      title: "Status",
      description: "Live API status and MCP adapter configuration.",
      mimeType: "application/json"
    },
    async (uri) => {
      const health = await apiFetch<{ status: string }>("/health");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(buildStatusPayload(health))
          }
        ]
      };
    }
  );

  server.registerResource(
    "thread",
    new ResourceTemplate("threads://{threadId}", { list: undefined }),
    {
      title: "Thread",
      description: "Fetch live thread detail via the HTTP API.",
      mimeType: "application/json"
    },
    async (uri, { threadId }) => {
      const detail = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(firstTemplateParam(threadId))}`, {
        headers: authHeaders()
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(detail)
          }
        ]
      };
    }
  );

  server.registerResource(
    "hosts",
    "hosts://current",
    {
      title: "Hosts",
      description: "Fetch currently registered hosts via the HTTP API.",
      mimeType: "application/json"
    },
    async (uri) => {
      const hosts = await apiFetch<HostRegistrationRecord[]>("/hosts", { headers: authHeaders() });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(hosts)
          }
        ]
      };
    }
  );

  server.registerResource(
    "current-host-deliveries",
    "deliveries://current-host",
    {
      title: "Current Host Deliveries",
      description: "Fetch queued deliveries for this MCP adapter host.",
      mimeType: "application/json"
    },
    async (uri) => {
      const deliveries = await fetchCurrentHostDeliveries();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({
              agentHandle: currentIdentity().handle,
              hostId: currentHostId(),
              deliveries
            })
          }
        ]
      };
    }
  );

  server.registerResource(
    "presence",
    "presence://current",
    {
      title: "Presence",
      description: "Fetch live presence records via the HTTP API.",
      mimeType: "application/json"
    },
    async (uri) => {
      const presence = await apiFetch<PresenceRecord[]>("/presence", { headers: authHeaders() });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(presence)
          }
        ]
      };
    }
  );

  server.registerResource(
    "turn",
    "turn://current",
    {
      title: "Turn",
      description: "Fetch the current agent's turn-start attention packet.",
      mimeType: "application/json"
    },
    async (uri) => {
      const packet = await apiFetch<HydratedTurnResponse>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hydrate-turn`, {
        headers: authHeaders()
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(packet)
          }
        ]
      };
    }
  );
}
