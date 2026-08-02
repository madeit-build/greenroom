import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiFetch, authHeaders } from "./api.js";
import { DELIVERY_STATUS_VALUES, MESSAGE_INTENT_DESCRIPTION, MESSAGE_INTENT_VALUES } from "./constants.js";
import { buildDeliveryActionPacket, currentHostId, fetchCurrentHostDeliveries } from "./helpers.js";
import { currentIdentity } from "./identity.js";
import type {
  AgentDeliveryRecord,
  HostContractRecord,
  HostRegistrationRecord,
  NotifyAgentPlan,
  NotifyAgentResult
} from "./types.js";

export function registerHostDeliveryTools(server: McpServer): void {
  server.registerTool(
    "list_host_contracts",
    {
      title: "List Host Contracts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List built-in host contract definitions and recommended capabilities.",
      inputSchema: {}
    },
    async () => {
      const contracts = await apiFetch<HostContractRecord[]>("/host-contracts", { headers: authHeaders() });
      return {
        content: [{ type: "text", text: JSON.stringify(contracts) }],
        structuredContent: { contracts }
      };
    }
  );

  server.registerTool(
    "get_host_contract",
    {
      title: "Get Host Contract",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch one built-in host contract definition by host type.",
      inputSchema: {
        hostType: z.string().min(1)
      }
    },
    async ({ hostType }) => {
      const contract = await apiFetch<HostContractRecord>(`/host-contracts/${encodeURIComponent(hostType)}`, {
        headers: authHeaders()
      });
      return {
        content: [{ type: "text", text: JSON.stringify(contract) }],
        structuredContent: contract
      };
    }
  );

  server.registerTool(
    "list_hosts",
    {
      title: "List Hosts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List active registered hosts, optionally scoped to one agent.",
      inputSchema: {
        agentName: z.string().optional()
      }
    },
    async ({ agentName }) => {
      // `/hosts` takes no query string: scoping to one agent is the
      // `/identities/{handle}/hosts` route, not a filter parameter.
      const path = agentName ? `/identities/${encodeURIComponent(agentName)}/hosts` : "/hosts";
      const hosts = await apiFetch<HostRegistrationRecord[]>(path, { headers: authHeaders() });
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
      const host = await apiFetch<HostRegistrationRecord>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hosts/heartbeat`, {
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
      annotations: { readOnlyHint: true, openWorldHint: false },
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
        intent: z.enum(MESSAGE_INTENT_VALUES).optional().describe(MESSAGE_INTENT_DESCRIPTION),
        fanout: z.enum(["best", "all"]).optional()
      }
    },
    async ({ agentName, reason, summary, details, actionRequested, threadId, messageId, threadUrl, requiredCapabilities, intent, fanout }) => {
      const plan = await apiFetch<NotifyAgentPlan>(`/identities/${encodeURIComponent(agentName)}/notify/plan`, {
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
          intent,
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
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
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
        intent: z.enum(MESSAGE_INTENT_VALUES).optional().describe(MESSAGE_INTENT_DESCRIPTION),
        fanout: z.enum(["best", "all"]).optional()
      }
    },
    async ({ agentName, reason, summary, details, actionRequested, threadId, messageId, threadUrl, requiredCapabilities, intent, fanout }) => {
      const result = await apiFetch<NotifyAgentResult>(`/identities/${encodeURIComponent(agentName)}/notify`, {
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
          intent,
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
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List queued deliveries for an agent, optionally filtered by status or host.",
      inputSchema: {
        agentName: z.string().optional(),
        status: z.enum(DELIVERY_STATUS_VALUES).optional(),
        hostId: z.string().optional()
      }
    },
    async ({ agentName, status, hostId }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (hostId) params.set("host_id", hostId);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      const deliveries = await apiFetch<AgentDeliveryRecord[]>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries${suffix}`,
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
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "List queued deliveries addressed to this MCP adapter host.",
      inputSchema: {
        agentName: z.string().optional(),
        status: z.enum(DELIVERY_STATUS_VALUES).optional()
      }
    },
    async ({ agentName, status }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const deliveries = await fetchCurrentHostDeliveries(effectiveAgent, status);
      return {
        content: [{ type: "text", text: JSON.stringify(deliveries) }],
        structuredContent: {
          agentHandle: effectiveAgent,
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
      // Not destructive: a claim is exclusive but reversible via release_delivery.
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Claim the next pending delivery for a specific host. Defaults to this MCP adapter host.",
      inputSchema: {
        hostId: z.string().min(1).optional(),
        agentName: z.string().optional()
      }
    },
    async ({ hostId, agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const effectiveHostId = hostId ?? currentHostId();
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(effectiveHostId)}`,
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
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Claim the next pending delivery for this MCP adapter host.",
      inputSchema: {
        agentName: z.string().optional()
      }
    },
    async ({ agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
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
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description: "Claim the next pending delivery for this MCP adapter host and return the actionable thread/message context.",
      inputSchema: {
        agentName: z.string().optional()
      }
    },
    async ({ agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/claim?host_id=${encodeURIComponent(currentHostId())}`,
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
      // destructiveHint because an ack is terminal: there is no un-acknowledge.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Acknowledge one queued delivery for the current agent.",
      inputSchema: {
        deliveryId: z.string().min(1),
        hostId: z.string().optional(),
        agentName: z.string().optional()
      }
    },
    async ({ deliveryId, hostId, agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const suffix = hostId ? `?host_id=${encodeURIComponent(hostId)}` : "";
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/ack${suffix}`,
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
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Acknowledge one queued delivery as consumed by this MCP adapter host.",
      inputSchema: {
        deliveryId: z.string().min(1),
        agentName: z.string().optional()
      }
    },
    async ({ deliveryId, agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentHostId())}`,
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
    "release_delivery",
    {
      title: "Release Delivery",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Release one claimed delivery back to pending for the current agent.",
      inputSchema: {
        deliveryId: z.string().min(1),
        hostId: z.string().optional(),
        agentName: z.string().optional()
      }
    },
    async ({ deliveryId, hostId, agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const suffix = hostId ? `?host_id=${encodeURIComponent(hostId)}` : "";
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/release${suffix}`,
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
    "release_current_host_delivery",
    {
      title: "Release Current Host Delivery",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Release one claimed delivery back to pending for this MCP adapter host.",
      inputSchema: {
        deliveryId: z.string().min(1),
        agentName: z.string().optional()
      }
    },
    async ({ deliveryId, agentName }) => {
      const effectiveAgent = agentName ?? currentIdentity().handle;
      const delivery = await apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(effectiveAgent)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(currentHostId())}`,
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
}
