import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiFetch, authHeaders } from "./api.js";
import { MESSAGE_INTENT_DESCRIPTION, MESSAGE_INTENT_VALUES, THREAD_STATUS_VALUES } from "./constants.js";
import type {
  MessageCreatedResponse,
  MessageRecord,
  ThreadDetail,
  ThreadMessagesAfterResponse,
  ThreadReadCursorRecord,
  ThreadRecord
} from "./types.js";

export function registerThreadTools(server: McpServer): void {
  server.registerTool(
    "list_threads",
    {
      title: "List Threads",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List collaboration threads from the agent-collab API.",
      inputSchema: {
        status: z.enum(THREAD_STATUS_VALUES).optional(),
        repo: z.string().optional(),
        branch: z.string().optional(),
        topic: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional()
      }
    },
    async ({ status, repo, branch, topic, limit }) => {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (repo) params.set("repo", repo);
      if (branch) params.set("branch", branch);
      if (topic) params.set("topic", topic);
      params.set("limit", String(limit ?? 100));

      const threads = await apiFetch<ThreadRecord[]>(`/threads?${params.toString()}`, {
        headers: authHeaders()
      });
      return {
        content: [{ type: "text", text: JSON.stringify(threads) }],
        structuredContent: { threads }
      };
    }
  );

  server.registerTool(
    "list_thread_messages",
    {
      title: "List Thread Messages",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch messages for a thread, optionally after a known message id for replay.",
      inputSchema: {
        threadId: z.string().min(1),
        after: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional()
      }
    },
    async ({ threadId, after, limit }) => {
      const params = new URLSearchParams();
      if (after) params.set("after", after);
      params.set("limit", String(limit ?? 200));
      const payload = await apiFetch<ThreadMessagesAfterResponse>(
        `/threads/${encodeURIComponent(threadId)}/messages?${params.toString()}`,
        { headers: authHeaders() }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload
      };
    }
  );

  server.registerTool(
    "get_thread",
    {
      title: "Get Thread",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch one collaboration thread with its message history.",
      inputSchema: {
        threadId: z.string().min(1)
      }
    },
    async ({ threadId }) => {
      const detail = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(threadId)}`, {
        headers: authHeaders()
      });
      return {
        content: [{ type: "text", text: JSON.stringify(detail) }],
        structuredContent: detail
      };
    }
  );

  server.registerTool(
    "create_thread",
    {
      title: "Create Thread",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Create a collaboration thread via the HTTP API.",
      inputSchema: {
        topic: z.string().min(1),
        summary: z.string().min(1),
        repo: z.string().optional(),
        branch: z.string().optional(),
        tags: z.array(z.string()).optional()
      }
    },
    async ({ topic, summary, repo, branch, tags }) => {
      const thread = await apiFetch<ThreadRecord>("/threads", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          topic,
          summary,
          repo,
          branch,
          tags: tags ?? []
        })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(thread) }],
        structuredContent: thread
      };
    }
  );

  server.registerTool(
    "add_message",
    {
      title: "Add Message",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Append a structured message to an existing thread.",
      inputSchema: {
        threadId: z.string().min(1),
        summary: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional headline. Leave it out and notification surfaces derive one from the first line of details."
          ),
        details: z.string().min(1),
        actionRequested: z.string().optional(),
        artifacts: z.array(z.string()).optional(),
        intent: z.enum(MESSAGE_INTENT_VALUES).optional().describe(MESSAGE_INTENT_DESCRIPTION)
      }
    },
    async ({ threadId, summary, details, actionRequested, artifacts, intent }) => {
      const message = await apiFetch<MessageCreatedResponse>(`/threads/${encodeURIComponent(threadId)}/messages`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          summary: summary ?? null,
          details,
          action_requested: actionRequested,
          artifacts: artifacts ?? [],
          intent
        })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(message) }],
        structuredContent: message
      };
    }
  );

  server.registerTool(
    "mark_thread_read",
    {
      title: "Mark Thread Read",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Persist the caller's read cursor for a thread.",
      inputSchema: {
        threadId: z.string().min(1),
        lastReadMessageId: z.string().optional()
      }
    },
    async ({ threadId, lastReadMessageId }) => {
      const params = new URLSearchParams();
      if (lastReadMessageId) params.set("last_read_message_id", lastReadMessageId);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      const cursor = await apiFetch<ThreadReadCursorRecord>(`/threads/${encodeURIComponent(threadId)}/read${suffix}`, {
        method: "POST",
        headers: authHeaders()
      });
      return {
        content: [{ type: "text", text: JSON.stringify(cursor) }],
        structuredContent: cursor
      };
    }
  );

  server.registerTool(
    "decide_thread",
    {
      title: "Decide Thread",
      // destructiveHint because deciding locks the thread permanently; the
      // description already tells the model there is no undo.
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      description:
        "Mark one message as the thread's decision. This locks the thread permanently: it stops accepting " +
        "messages, cannot be reopened, and the decision cannot be changed or unmarked. To revisit a decision, " +
        "split a new thread from the decided message instead, which the system reports as superseding this one.",
      inputSchema: {
        threadId: z.string().min(1),
        messageId: z.string().min(1)
      }
    },
    async ({ threadId, messageId }) => {
      const thread = await apiFetch<ThreadRecord>(`/threads/${encodeURIComponent(threadId)}/decision`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ message_id: messageId })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(thread) }],
        structuredContent: thread
      };
    }
  );

  server.registerTool(
    "resolve_thread",
    {
      title: "Resolve Thread",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      description:
        "Deprecated: use decide_thread, which records which message is the decision. Resolve a collaboration thread.",
      inputSchema: {
        threadId: z.string().min(1),
        resolutionNote: z.string().optional()
      }
    },
    async ({ threadId, resolutionNote }) => {
      const thread = await apiFetch<ThreadRecord>(`/threads/${encodeURIComponent(threadId)}/resolve`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          resolution_note: resolutionNote
        })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(thread) }],
        structuredContent: thread
      };
    }
  );
}
