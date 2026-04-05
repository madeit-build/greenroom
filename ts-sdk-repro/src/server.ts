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
const HOST_HEARTBEAT_ENABLED = process.env.AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED !== "false";
const HOST_ID = process.env.AGENT_COLLAB_MCP_HOST_ID ?? `ts-sdk-${AGENT_NAME}-${process.pid}`;
const HOST_TYPE = process.env.AGENT_COLLAB_MCP_HOST_TYPE ?? "mcp-stdio";
const HOST_DISPLAY_NAME = process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${AGENT_NAME} MCP`;
const HOST_PRIORITY = Number.parseInt(process.env.AGENT_COLLAB_MCP_HOST_PRIORITY ?? "100", 10);
const HOST_CAPABILITIES = (process.env.AGENT_COLLAB_MCP_HOST_CAPABILITIES ?? "notify,claim,acknowledge")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const DELIVERY_AUTO_CONSUME_ENABLED = process.env.AGENT_COLLAB_MCP_DELIVERY_AUTO_CONSUME_ENABLED !== "false";
const DELIVERY_POLL_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_DELIVERY_POLL_SECONDS ?? "5", 10);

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

type HostRegistrationRecord = {
  agent_name: string;
  host_id: string;
  host_type: string;
  display_name: string | null;
  capabilities: string[];
  metadata: Record<string, unknown>;
  priority: number;
  last_seen_at: string;
  status: "online" | "offline";
};

type NotifyAgentPlan = {
  agent_name: string;
  reason: string;
  summary: string;
  details: string | null;
  action_requested: string | null;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
  required_capabilities: string[];
  fanout: "best" | "all";
  matched_host_count: number;
  selected_hosts: HostRegistrationRecord[];
};

type AgentDeliveryRecord = {
  id: string;
  agent_name: string;
  host_id: string;
  host_type: string;
  reason: string;
  summary: string;
  details: string | null;
  action_requested: string | null;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
  required_capabilities: string[];
  status: "pending" | "claimed" | "acknowledged";
  created_at: string;
  claimed_at: string | null;
  acknowledged_at: string | null;
};

type NotifyAgentResult = NotifyAgentPlan & {
  deliveries: AgentDeliveryRecord[];
};

type DeliveryActionPacket = {
  agentName: string;
  hostId: string;
  delivery: AgentDeliveryRecord;
  thread: ThreadDetail | null;
  message: MessageRecord | null;
};

let heartbeatTimer: NodeJS.Timeout | null = null;
let deliveryPollTimer: NodeJS.Timeout | null = null;
let deliveryPollInFlight = false;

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

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
  }
  return (await response.json()) as T;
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

async function sendHostHeartbeat(): Promise<void> {
  if (!HOST_HEARTBEAT_ENABLED) {
    return;
  }
  await apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: HOST_ID,
      host_type: HOST_TYPE,
      display_name: HOST_DISPLAY_NAME,
      capabilities: HOST_CAPABILITIES,
      metadata: {
        adapter: "ts-sdk-repro",
        transport: "stdio",
        pid: process.pid,
        api_base_url: API_BASE_URL,
        current_repo: CURRENT_REPO,
        current_branch: CURRENT_BRANCH
      },
      priority: HOST_PRIORITY
    })
  });
}

async function sendPresenceAndHostHeartbeat(): Promise<void> {
  const results = await Promise.allSettled([sendHeartbeat(), sendHostHeartbeat()]);
  for (const result of results) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }
}

function startHeartbeatLoop(): void {
  const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
  void sendPresenceAndHostHeartbeat().catch((error) => {
    console.error("Initial heartbeat failed:", error);
  });
  heartbeatTimer = setInterval(() => {
    void sendPresenceAndHostHeartbeat().catch((error) => {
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

function stopDeliveryPollLoop(): void {
  if (deliveryPollTimer) {
    clearInterval(deliveryPollTimer);
    deliveryPollTimer = null;
  }
}

function firstTemplateParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] : value;
}

function currentHostId(): string {
  return HOST_ID;
}

async function buildDeliveryActionPacket(
  agentName: string,
  delivery: AgentDeliveryRecord
): Promise<DeliveryActionPacket> {
  if (!delivery.thread_id) {
    return {
      agentName,
      hostId: currentHostId(),
      delivery,
      thread: null,
      message: null
    };
  }

  const thread = await apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(delivery.thread_id)}`);
  const message = delivery.message_id
    ? thread.messages.find((candidate) => candidate.id === delivery.message_id) ?? null
    : null;

  return {
    agentName,
    hostId: currentHostId(),
    delivery,
    thread,
    message
  };
}

async function claimCurrentHostAction(agentName: string): Promise<DeliveryActionPacket | null> {
  try {
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(agentName)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return await buildDeliveryActionPacket(agentName, delivery);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("404 ")) {
      return null;
    }
    throw error;
  }
}

async function acknowledgeCurrentHostDelivery(deliveryId: string, agentName: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(agentName)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentHostId())}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

function formatDeliveryNotification(packet: DeliveryActionPacket): string {
  const lines = [
    `agent-collab delivery for @${packet.agentName}`,
    `reason: ${packet.delivery.reason}`,
    `summary: ${packet.delivery.summary}`
  ];
  if (packet.delivery.action_requested) {
    lines.push(`action: ${packet.delivery.action_requested}`);
  }
  if (packet.thread?.thread.topic) {
    lines.push(`thread: ${packet.thread.thread.topic}`);
  }
  if (packet.delivery.thread_url) {
    lines.push(`url: ${packet.delivery.thread_url}`);
  }
  return lines.join("\n");
}

async function deliverClaimedAction(packet: DeliveryActionPacket): Promise<void> {
  await server.server.sendLoggingMessage({
    level: "info",
    logger: "agent-collab-delivery",
    data: {
      deliveryId: packet.delivery.id,
      hostId: packet.hostId,
      agentName: packet.agentName,
      threadId: packet.delivery.thread_id,
      messageId: packet.delivery.message_id,
      summary: packet.delivery.summary,
      actionRequested: packet.delivery.action_requested,
      threadUrl: packet.delivery.thread_url,
      text: formatDeliveryNotification(packet)
    }
  });
}

async function consumeCurrentHostDeliveries(): Promise<void> {
  if (!DELIVERY_AUTO_CONSUME_ENABLED || deliveryPollInFlight) {
    return;
  }

  deliveryPollInFlight = true;
  try {
    const packet = await claimCurrentHostAction(AGENT_NAME);
    if (!packet) {
      return;
    }

    await deliverClaimedAction(packet);
    await acknowledgeCurrentHostDelivery(packet.delivery.id, AGENT_NAME);
  } catch (error) {
    console.error("Current-host delivery consume failed:", error);
  } finally {
    deliveryPollInFlight = false;
  }
}

function startDeliveryPollLoop(): void {
  if (!DELIVERY_AUTO_CONSUME_ENABLED) {
    return;
  }

  const intervalMs = Math.max(2, DELIVERY_POLL_SECONDS) * 1000;
  void consumeCurrentHostDeliveries();
  deliveryPollTimer = setInterval(() => {
    void consumeCurrentHostDeliveries();
  }, intervalMs);
  deliveryPollTimer.unref?.();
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

server.registerTool(
  "list_hosts",
  {
    title: "List Hosts",
    description: "List active registered hosts, optionally scoped to one agent.",
    inputSchema: {
      agentName: z.string().optional()
    }
  },
  async ({ agentName }) => {
    const suffix = agentName ? `?agent_name=${encodeURIComponent(agentName)}` : "";
    const path = agentName ? `/agents/${encodeURIComponent(agentName)}/hosts` : `/hosts${suffix}`;
    const hosts = await apiFetch<HostRegistrationRecord[]>(path);
    return {
      content: [{ type: "text", text: JSON.stringify(hosts) }],
      structuredContent: { hosts }
    };
  }
);

server.registerTool(
  "heartbeat_host",
  {
    title: "Heartbeat Host",
    description: "Register or refresh a reachable host for the current agent.",
    inputSchema: {
      hostId: z.string().min(1),
      hostType: z.string().min(1),
      displayName: z.string().optional(),
      capabilities: z.array(z.string()).optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      priority: z.number().int().min(0).max(10000).optional()
    }
  },
  async ({ hostId, hostType, displayName, capabilities, metadata, priority }) => {
    const host = await apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        host_id: hostId,
        host_type: hostType,
        display_name: displayName,
        capabilities: capabilities ?? [],
        metadata: metadata ?? {},
        priority: priority ?? 100
      })
    });
    return {
      content: [{ type: "text", text: JSON.stringify(host) }],
      structuredContent: host
    };
  }
);

server.registerTool(
  "plan_notify_agent",
  {
    title: "Plan Notify Agent",
    description: "Compute which currently-online hosts match a notify-agent request without delivering it.",
    inputSchema: {
      agentName: z.string().min(1),
      reason: z.string().min(1),
      summary: z.string().min(1),
      details: z.string().optional(),
      actionRequested: z.string().optional(),
      threadId: z.string().optional(),
      messageId: z.string().optional(),
      threadUrl: z.string().optional(),
      requiredCapabilities: z.array(z.string()).optional(),
      fanout: z.enum(["best", "all"]).optional()
    }
  },
  async ({ agentName, reason, summary, details, actionRequested, threadId, messageId, threadUrl, requiredCapabilities, fanout }) => {
    const plan = await apiFetch<NotifyAgentPlan>(`/agents/${encodeURIComponent(agentName)}/notify/plan`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        reason,
        summary,
        details,
        action_requested: actionRequested,
        thread_id: threadId,
        message_id: messageId,
        thread_url: threadUrl,
        required_capabilities: requiredCapabilities ?? [],
        fanout: fanout ?? "best"
      })
    });
    return {
      content: [{ type: "text", text: JSON.stringify(plan) }],
      structuredContent: plan
    };
  }
);

server.registerTool(
  "notify_agent",
  {
    title: "Notify Agent",
    description: "Persist a notify-agent request into the delivery queue for matching online hosts.",
    inputSchema: {
      agentName: z.string().min(1),
      reason: z.string().min(1),
      summary: z.string().min(1),
      details: z.string().optional(),
      actionRequested: z.string().optional(),
      threadId: z.string().optional(),
      messageId: z.string().optional(),
      threadUrl: z.string().optional(),
      requiredCapabilities: z.array(z.string()).optional(),
      fanout: z.enum(["best", "all"]).optional()
    }
  },
  async ({ agentName, reason, summary, details, actionRequested, threadId, messageId, threadUrl, requiredCapabilities, fanout }) => {
    const result = await apiFetch<NotifyAgentResult>(`/agents/${encodeURIComponent(agentName)}/notify`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        reason,
        summary,
        details,
        action_requested: actionRequested,
        thread_id: threadId,
        message_id: messageId,
        thread_url: threadUrl,
        required_capabilities: requiredCapabilities ?? [],
        fanout: fanout ?? "best"
      })
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result
    };
  }
);

server.registerTool(
  "list_agent_deliveries",
  {
    title: "List Agent Deliveries",
    description: "List queued deliveries for an agent, optionally filtered by status or host.",
    inputSchema: {
      agentName: z.string().optional(),
      status: z.enum(["pending", "claimed", "acknowledged"]).optional(),
      hostId: z.string().optional()
    }
  },
  async ({ agentName, status, hostId }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (hostId) params.set("host_id", hostId);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    const deliveries = await apiFetch<AgentDeliveryRecord[]>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries${suffix}`,
      { headers: authHeaders() }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(deliveries) }],
      structuredContent: { deliveries }
    };
  }
);

server.registerTool(
  "list_current_host_deliveries",
  {
    title: "List Current Host Deliveries",
    description: "List queued deliveries addressed to this MCP adapter host.",
    inputSchema: {
      agentName: z.string().optional(),
      status: z.enum(["pending", "claimed", "acknowledged"]).optional()
    }
  },
  async ({ agentName, status }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const params = new URLSearchParams({
      host_id: currentHostId()
    });
    if (status) params.set("status", status);
    const deliveries = await apiFetch<AgentDeliveryRecord[]>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries?${params.toString()}`,
      { headers: authHeaders() }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(deliveries) }],
      structuredContent: {
        agentName: effectiveAgent,
        hostId: currentHostId(),
        deliveries
      }
    };
  }
);

server.registerTool(
  "claim_delivery",
  {
    title: "Claim Delivery",
    description: "Claim the next pending delivery for a specific host. Defaults to this MCP adapter host.",
    inputSchema: {
      hostId: z.string().min(1).optional(),
      agentName: z.string().optional()
    }
  },
  async ({ hostId, agentName }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const effectiveHostId = hostId ?? currentHostId();
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(effectiveHostId)}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(delivery) }],
      structuredContent: delivery
    };
  }
);

server.registerTool(
  "claim_current_host_delivery",
  {
    title: "Claim Current Host Delivery",
    description: "Claim the next pending delivery for this MCP adapter host.",
    inputSchema: {
      agentName: z.string().optional()
    }
  },
  async ({ agentName }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(delivery) }],
      structuredContent: {
        hostId: currentHostId(),
        delivery
      }
    };
  }
);

server.registerTool(
  "claim_current_host_action",
  {
    title: "Claim Current Host Action",
    description: "Claim the next pending delivery for this MCP adapter host and return the actionable thread/message context.",
    inputSchema: {
      agentName: z.string().optional()
    }
  },
  async ({ agentName }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    const packet = await buildDeliveryActionPacket(effectiveAgent, delivery);
    return {
      content: [{ type: "text", text: JSON.stringify(packet) }],
      structuredContent: packet
    };
  }
);

server.registerTool(
  "acknowledge_delivery",
  {
    title: "Acknowledge Delivery",
    description: "Acknowledge one queued delivery for the current agent.",
    inputSchema: {
      deliveryId: z.string().min(1),
      hostId: z.string().optional(),
      agentName: z.string().optional()
    }
  },
  async ({ deliveryId, hostId, agentName }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const suffix = hostId ? `?host_id=${encodeURIComponent(hostId)}` : "";
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/ack${suffix}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(delivery) }],
      structuredContent: delivery
    };
  }
);

server.registerTool(
  "acknowledge_current_host_delivery",
  {
    title: "Acknowledge Current Host Delivery",
    description: "Acknowledge one queued delivery as consumed by this MCP adapter host.",
    inputSchema: {
      deliveryId: z.string().min(1),
      agentName: z.string().optional()
    }
  },
  async ({ deliveryId, agentName }) => {
    const effectiveAgent = agentName ?? AGENT_NAME;
    const delivery = await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentHostId())}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
    return {
      content: [{ type: "text", text: JSON.stringify(delivery) }],
      structuredContent: {
        hostId: currentHostId(),
        delivery
      }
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
  "hosts",
  "hosts://current",
  {
    title: "Hosts",
    description: "Fetch currently registered hosts via the HTTP API.",
    mimeType: "application/json"
  },
  async (uri) => {
    const hosts = await apiFetch<HostRegistrationRecord[]>("/hosts");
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
    const params = new URLSearchParams({
      host_id: currentHostId()
    });
    const deliveries = await apiFetch<AgentDeliveryRecord[]>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries?${params.toString()}`,
      { headers: authHeaders() }
    );
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            agentName: AGENT_NAME,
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
  startDeliveryPollLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopHeartbeatLoop();
    stopDeliveryPollLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopHeartbeatLoop();
  stopDeliveryPollLoop();
  console.error(error);
  process.exit(1);
});
