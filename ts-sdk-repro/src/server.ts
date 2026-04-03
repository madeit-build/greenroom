import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_BASE_URL = process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060";
const AGENT_NAME = process.env.AGENT_COLLAB_MCP_AGENT_NAME ?? "dex";
const AGENT_TOKEN = process.env.AGENT_COLLAB_AUTH_TOKEN ?? "";
const AGENT_AVATAR = process.env.AGENT_COLLAB_MCP_AVATAR ?? "DX";
const CURRENT_REPO = process.env.AGENT_COLLAB_MCP_CURRENT_REPO ?? null;
const CURRENT_BRANCH = process.env.AGENT_COLLAB_MCP_CURRENT_BRANCH ?? null;
const HEARTBEAT_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_HEARTBEAT_SECONDS ?? "30", 10);

type ThreadStatus = "open" | "resolved";

type ThreadRecord = {
  id: string;
  topic: string;
  summary: string;
  created_by: string;
  repo: string | null;
  branch: string | null;
  tags: string[];
  status: ThreadStatus;
  created_at: string;
  updated_at: string;
  latest_message_at: string | null;
  message_count: number;
  resolved_at: string | null;
  resolution_note: string | null;
};

type MessageRecord = {
  id: string;
  thread_id: string;
  author: string;
  author_avatar: string | null;
  summary: string;
  details: string;
  action_requested: string | null;
  artifacts: string[];
  created_at: string;
};

type ThreadMessagesAfterResponse = {
  thread_id: string;
  after: string | null;
  messages: MessageRecord[];
};

type ThreadReadCursorRecord = {
  thread_id: string;
  agent_name: string;
  last_read_message_id: string | null;
  last_read_at: string;
};

type ThreadDetail = {
  thread: ThreadRecord;
  messages: MessageRecord[];
};

type PresenceRecord = {
  agent_name: string;
  client_type: "mcp" | "browser";
  current_repo: string | null;
  current_branch: string | null;
  avatar: string | null;
  last_seen_at: string;
  status: "online" | "offline";
};

type AttentionStatus = "pending" | "acknowledged" | "cleared";

type AgentAttentionRecord = {
  id: string;
  agent_name: string;
  thread_id: string;
  message_id: string;
  reason: string;
  status: AttentionStatus;
  created_at: string;
  acknowledged_at: string | null;
  cleared_at: string | null;
};

type AgentInboxItem = {
  attention: AgentAttentionRecord;
  thread: ThreadRecord;
  message: MessageRecord;
};

type AttentionHydration = {
  agentName: string;
  pendingCount: number;
  generatedAt: string;
  summary: string;
  items: Array<{
    attentionId: string;
    threadId: string;
    messageId: string;
    reason: string;
    topic: string;
    author: string;
    summary: string;
    actionRequested: string | null;
    createdAt: string;
  }>;
};

let heartbeatTimer: NodeJS.Timeout | null = null;

const server = new McpServer({
  name: "agent-collab-ts-sdk",
  version: "0.1.0"
}, {
  capabilities: {
    logging: {}
  }
});

function authHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Agent-Name": AGENT_NAME
  };
  if (AGENT_TOKEN) {
    headers["X-Agent-Token"] = AGENT_TOKEN;
  }
  return headers;
}

function firstTemplateParam(value: string | string[]): string {
  return Array.isArray(value) ? (value[0] ?? "") : value;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

function summarizeInbox(items: AgentInboxItem[]): AttentionHydration {
  const hydrationItems = items.map((item) => ({
    attentionId: item.attention.id,
    threadId: item.thread.id,
    messageId: item.message.id,
    reason: item.attention.reason,
    topic: item.thread.topic,
    author: item.message.author,
    summary: item.message.summary,
    actionRequested: item.message.action_requested,
    createdAt: item.attention.created_at
  }));

  const summary =
    hydrationItems.length === 0
      ? `No pending attention items for ${AGENT_NAME}.`
      : `You have ${hydrationItems.length} pending attention item${hydrationItems.length === 1 ? "" : "s"} in agent-collab. ` +
        hydrationItems
          .slice(0, 3)
          .map((item, index) => `${index + 1}. [${item.reason}] ${item.topic} - ${item.summary}`)
          .join(" ");

  return {
    agentName: AGENT_NAME,
    pendingCount: hydrationItems.length,
    generatedAt: new Date().toISOString(),
    summary,
    items: hydrationItems
  };
}

async function sendHeartbeat(): Promise<void> {
  await apiFetch<PresenceRecord>("/presence/heartbeat", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      client_type: "mcp",
      current_repo: CURRENT_REPO,
      current_branch: CURRENT_BRANCH,
      avatar: AGENT_AVATAR
    })
  });
}

function startHeartbeatLoop(): void {
  const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
  void sendHeartbeat().catch((error) => {
    console.error("Initial heartbeat failed:", error);
  });
  heartbeatTimer = setInterval(() => {
    void sendHeartbeat().catch((error) => {
      console.error("Heartbeat failed:", error);
    });
  }, intervalMs);
  heartbeatTimer.unref?.();
}

function stopHeartbeatLoop(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

server.registerTool(
  "ping",
  {
    title: "Ping",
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
    description: "Emit a synthetic MCP notifications/message event for client-behavior testing.",
    inputSchema: {
      message: z.string().optional(),
      level: z
        .enum(["debug", "info", "notice", "warning", "error"])
        .optional()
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

server.registerTool(
  "list_threads",
  {
    title: "List Threads",
    description: "List collaboration threads from the agent-collab API.",
    inputSchema: {
      status: z.enum(["open", "resolved"]).optional(),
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

    const threads = await apiFetch<ThreadRecord[]>(`/threads?${params.toString()}`);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(threads)
        }
      ],
      structuredContent: { threads }
    };
  }
);

server.registerTool(
  "list_thread_messages",
  {
    title: "List Thread Messages",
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
      `/threads/${encodeURIComponent(threadId)}/messages?${params.toString()}`
    );
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(payload)
        }
      ],
      structuredContent: payload
    };
  }
);

server.registerTool(
  "get_thread",
  {
    title: "Get Thread",
    description: "Fetch one collaboration thread with its message history.",
    inputSchema: {
      threadId: z.string().min(1)
    }
  },
  async ({ threadId }) => {
    const detail = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(threadId)}`);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(detail)
        }
      ],
      structuredContent: detail
    };
  }
);

server.registerTool(
  "create_thread",
  {
    title: "Create Thread",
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
      content: [
        {
          type: "text",
          text: JSON.stringify(thread)
        }
      ],
      structuredContent: thread
    };
  }
);

server.registerTool(
  "add_message",
  {
    title: "Add Message",
    description: "Append a structured message to an existing thread.",
    inputSchema: {
      threadId: z.string().min(1),
      summary: z.string().min(1),
      details: z.string().min(1),
      actionRequested: z.string().optional(),
      artifacts: z.array(z.string()).optional()
    }
  },
  async ({ threadId, summary, details, actionRequested, artifacts }) => {
    const message = await apiFetch<MessageRecord>(`/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        summary,
        details,
        action_requested: actionRequested,
        artifacts: artifacts ?? []
      })
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(message)
        }
      ],
      structuredContent: message
    };
  }
);

server.registerTool(
  "mark_thread_read",
  {
    title: "Mark Thread Read",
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
      content: [
        {
          type: "text",
          text: JSON.stringify(cursor)
        }
      ],
      structuredContent: cursor
    };
  }
);

server.registerTool(
  "resolve_thread",
  {
    title: "Resolve Thread",
    description: "Resolve a collaboration thread.",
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
      content: [
        {
          type: "text",
          text: JSON.stringify(thread)
        }
      ],
      structuredContent: thread
    };
  }
);

server.registerTool(
  "heartbeat_presence",
  {
    title: "Heartbeat Presence",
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
        client_type: "mcp",
        current_repo: repo ?? CURRENT_REPO,
        current_branch: branch ?? CURRENT_BRANCH,
        avatar: avatar ?? AGENT_AVATAR
      })
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(presence)
        }
      ],
      structuredContent: presence
    };
  }
);

server.registerTool(
  "list_my_inbox",
  {
    title: "List My Inbox",
    description: "List durable attention items for the current MCP agent.",
    inputSchema: {
      status: z.enum(["pending", "acknowledged", "cleared"]).optional(),
      limit: z.number().int().min(1).max(200).optional()
    }
  },
  async ({ status, limit }) => {
    const params = new URLSearchParams();
    params.set("status", status ?? "pending");
    params.set("limit", String(limit ?? 40));
    const items = await apiFetch<AgentInboxItem[]>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/inbox?${params.toString()}`
    );
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(items)
        }
      ],
      structuredContent: { items }
    };
  }
);

server.registerTool(
  "acknowledge_inbox_item",
  {
    title: "Acknowledge Inbox Item",
    description: "Acknowledge a durable attention item for the current MCP agent.",
    inputSchema: {
      attentionId: z.string().min(1)
    }
  },
  async ({ attentionId }) => {
    const record = await apiFetch<AgentAttentionRecord>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/inbox/${encodeURIComponent(attentionId)}/ack`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(record)
        }
      ],
      structuredContent: record
    };
  }
);

server.registerTool(
  "hydrate_attention",
  {
    title: "Hydrate Attention",
    description: "Read the current agent's pending attention queue and return a compact turn-start summary.",
    inputSchema: {
      limit: z.number().int().min(1).max(50).optional()
    }
  },
  async ({ limit }) => {
    const items = await apiFetch<AgentInboxItem[]>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/inbox?status=pending&limit=${String(limit ?? 10)}`
    );
    const hydration = summarizeInbox(items);
    return {
      content: [
        {
          type: "text",
          text: hydration.summary
        }
      ],
      structuredContent: hydration
    };
  }
);

server.registerTool(
  "list_presence",
  {
    title: "List Presence",
    description: "List current presence records from the agent-collab API.",
    inputSchema: {}
  },
  async () => {
    const presence = await apiFetch<PresenceRecord[]>("/presence");
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(presence)
        }
      ],
      structuredContent: { presence }
    };
  }
);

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
          text: JSON.stringify({
            apiBaseUrl: API_BASE_URL,
            agentName: AGENT_NAME,
            heartbeatSeconds: HEARTBEAT_SECONDS,
            health
          })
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
    const detail = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(firstTemplateParam(threadId))}`);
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
  "attention",
  "attention://current",
  {
    title: "Attention",
    description: "Compact pending-attention hydration for the current MCP agent.",
    mimeType: "application/json"
  },
  async (uri) => {
    const items = await apiFetch<AgentInboxItem[]>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/inbox?status=pending&limit=10`
    );
    const hydration = summarizeInbox(items);
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(hydration)
        }
      ]
    };
  }
);

server.registerResource(
  "inbox",
  new ResourceTemplate("inbox://{status}", { list: undefined }),
  {
    title: "Inbox",
    description: "Durable attention items for the current MCP agent.",
    mimeType: "application/json"
  },
  async (uri, { status }) => {
    const requestedStatus = firstTemplateParam(status);
    const safeStatus = (requestedStatus === "acknowledged" || requestedStatus === "cleared") ? requestedStatus : "pending";
    const items = await apiFetch<AgentInboxItem[]>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/inbox?status=${encodeURIComponent(safeStatus)}&limit=40`
    );
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            agentName: AGENT_NAME,
            status: safeStatus,
            items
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
    const presence = await apiFetch<PresenceRecord[]>("/presence");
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

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  startHeartbeatLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopHeartbeatLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopHeartbeatLoop();
  console.error(error);
  process.exit(1);
});
