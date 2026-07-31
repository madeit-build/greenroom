import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerCoreTools(server: McpServer): void {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      description: "Return a simple pong response from the TypeScript MCP adapter.",
      inputSchema: {
        message: z.string().optional()
      }
    },
    async ({ message }) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: true,
            pong: message ?? "pong"
          })
        }
      ],
      structuredContent: {
        ok: true,
        pong: message ?? "pong"
      }
    })
  );

  server.registerTool(
    "trigger_test_notification",
    {
      title: "Trigger Test Notification",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Emit a synthetic MCP notifications/message event for client-behavior testing.",
      inputSchema: {
        message: z.string().optional(),
        level: z.enum(["debug", "info", "notice", "warning", "error"]).optional()
      }
    },
    async ({ message, level }, extra) => {
      const notificationText = message ?? "Synthetic MCP notification from agent-collab TS adapter";
      await extra.sendNotification({
        method: "notifications/message",
        params: {
          level: level ?? "info",
          logger: "agent-collab-phase-3-repro",
          data: {
            synthetic: true,
            source: "trigger_test_notification",
            message: notificationText,
            timestamp: new Date().toISOString()
          }
        }
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              triggered: true,
              notification: notificationText,
              level: level ?? "info"
            })
          }
        ],
        structuredContent: {
          ok: true,
          triggered: true,
          notification: notificationText,
          level: level ?? "info"
        }
      };
    }
  );
}
