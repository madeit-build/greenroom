import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import type { AgentDeliveryRecord, CodexRpcHostMetadata, HostRegistrationRecord } from "./types.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_DELIVERY_POLL_SECONDS", 5);
const CONSUME_ONCE = process.env.AGENT_COLLAB_CODEX_RPC_CONSUME_ONCE === "true";
const HOST_ID = requiredEnv("AGENT_COLLAB_CODEX_RPC_HOST_ID");
const CLIENT_NAME = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_NAME ?? "agent-collab-codex-rpc";
const CLIENT_VERSION = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_VERSION ?? "0.1.0";
const PREFERRED_MODE = process.env.AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE ?? "auto";

let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;
let nextRequestId = 1;

type JsonRpcSuccess<T> = {
  jsonrpc: "2.0";
  id: number;
  result: T;
};

type JsonRpcFailure = {
  jsonrpc: "2.0";
  id: number;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
};

type JsonRpcMessage<T> = JsonRpcSuccess<T> | JsonRpcFailure | { jsonrpc: "2.0"; method: string; params?: unknown };

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function parseIntegerEnv(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (!rawValue) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`${name} must be an integer`);
  }
  return parsed;
}

function asCodexRpcMetadata(host: HostRegistrationRecord): CodexRpcHostMetadata {
  return host.metadata as CodexRpcHostMetadata;
}

function rpcInitializePayload() {
  return {
    clientInfo: {
      name: CLIENT_NAME,
      version: CLIENT_VERSION
    },
    capabilities: {
      experimentalApi: true
    }
  };
}

function buildDeliveryInput(delivery: AgentDeliveryRecord): string {
  const lines = [
    "New agent-collab attention.",
    `Reason: ${delivery.reason}`,
    `Summary: ${delivery.summary}`
  ];
  if (delivery.action_requested) {
    lines.push(`Action requested: ${delivery.action_requested}`);
  }
  if (delivery.details) {
    lines.push("", delivery.details);
  }
  if (delivery.thread_url) {
    lines.push("", `Thread URL: ${delivery.thread_url}`);
  }
  return lines.join("\n");
}

function buildUserInputItems(delivery: AgentDeliveryRecord): Array<{ type: "text"; text: string; text_elements: [] }> {
  return [
    {
      type: "text",
      text: buildDeliveryInput(delivery),
      text_elements: []
    }
  ];
}

function isWaitingOnApproval(metadata: CodexRpcHostMetadata): boolean {
  return metadata.thread_active_flags?.includes("waitingOnApproval") ?? false;
}

function selectDeliveryMode(
  host: HostRegistrationRecord,
  metadata: CodexRpcHostMetadata,
  delivery: AgentDeliveryRecord
): "start" | "steer" {
  if (
    delivery.required_capabilities.includes("resume") &&
    metadata.session_topology === "shared-app-server"
  ) {
    throw new Error(
      `codex-rpc host ${host.host_id} uses shared-app-server topology and cannot satisfy resume-required delivery ${delivery.id}`
    );
  }

  const approvalBlocked = isWaitingOnApproval(metadata);
  const canSteer = host.capabilities.includes("steer") && Boolean(metadata.active_turn_id) && !approvalBlocked;
  if (delivery.required_capabilities.includes("steer") && !canSteer) {
    if (approvalBlocked) {
      throw new Error(
        `codex-rpc host ${host.host_id} cannot satisfy steer-required delivery ${delivery.id} while thread is waitingOnApproval`
      );
    }
    throw new Error(
      `codex-rpc host ${host.host_id} cannot satisfy steer-required delivery ${delivery.id} without metadata.active_turn_id`
    );
  }

  if (PREFERRED_MODE === "start") {
    return "start";
  }
  if (PREFERRED_MODE === "steer" && canSteer) {
    return "steer";
  }
  if (canSteer) {
    return "steer";
  }
  return "start";
}

async function listHosts(): Promise<HostRegistrationRecord[]> {
  return apiFetch<HostRegistrationRecord[]>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts`, {
    headers: authHeaders()
  });
}

async function getCurrentCodexRpcHost(): Promise<HostRegistrationRecord> {
  const hosts = await listHosts();
  const host = hosts.find((candidate) => candidate.host_id === HOST_ID);
  if (!host) {
    throw new Error(`No host registration found for host_id=${HOST_ID}`);
  }
  if (host.host_type !== "codex-rpc") {
    throw new Error(`Host ${HOST_ID} is ${host.host_type}, expected codex-rpc`);
  }
  return host;
}

async function claimCurrentDelivery(): Promise<AgentDeliveryRecord | null> {
  try {
    return await apiFetch<AgentDeliveryRecord>(
      `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/claim?host_id=${encodeURIComponent(HOST_ID)}`,
      {
        method: "POST",
        headers: authHeaders()
      }
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("404 ")) {
      return null;
    }
    throw error;
  }
}

async function acknowledgeDelivery(deliveryId: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(HOST_ID)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function releaseDelivery(deliveryId: string): Promise<void> {
  await apiFetch<AgentDeliveryRecord>(
    `/agents/${encodeURIComponent(AGENT_NAME)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(HOST_ID)}`,
    {
      method: "POST",
      headers: authHeaders()
    }
  );
}

async function sendJsonRpc<T>(socket: WebSocket, method: string, params?: unknown): Promise<T> {
  const requestId = nextRequestId++;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: requestId,
    method,
    params
  });

  return new Promise<T>((resolve, reject) => {
    const handleMessage = (event: MessageEvent<string>) => {
      try {
        const message = JSON.parse(event.data) as JsonRpcMessage<T>;
        if (!("id" in message) || message.id !== requestId) {
          return;
        }
        socket.removeEventListener("message", handleMessage as EventListener);
        if ("error" in message) {
          reject(new Error(`${method} failed: ${message.error.message}`));
          return;
        }
        resolve(message.result);
      } catch (error) {
        socket.removeEventListener("message", handleMessage as EventListener);
        reject(error);
      }
    };

    socket.addEventListener("message", handleMessage as EventListener);
    socket.send(payload);
  });
}

async function withWebSocket<T>(endpoint: string, fn: (socket: WebSocket) => Promise<T>): Promise<T> {
  const socket = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error(`Failed to connect to ${endpoint}`)), { once: true });
  });

  try {
    return await fn(socket);
  } finally {
    socket.close();
  }
}

async function deliverViaCodexRpc(host: HostRegistrationRecord, delivery: AgentDeliveryRecord): Promise<{ mode: string }> {
  const metadata = asCodexRpcMetadata(host);
  if (!metadata.endpoint) {
    throw new Error(`codex-rpc host ${host.host_id} is missing metadata.endpoint`);
  }
  if (metadata.transport !== "websocket") {
    throw new Error(`codex-rpc delivery executor currently supports websocket transport only, got ${metadata.transport}`);
  }

  return withWebSocket(metadata.endpoint, async (socket) => {
    await sendJsonRpc(socket, "initialize", rpcInitializePayload());

    const input = buildUserInputItems(delivery);
    const mode = selectDeliveryMode(host, metadata, delivery);

    if (mode === "steer") {
      await sendJsonRpc(socket, "turn/steer", {
        threadId: metadata.thread_id,
        expectedTurnId: metadata.active_turn_id,
        input
      });
      return { mode };
    }

    await sendJsonRpc(socket, "turn/start", {
      threadId: metadata.thread_id,
      input
    });
    return { mode };
  });
}

async function consumeOnce(): Promise<void> {
  if (pollInFlight) {
    return;
  }
  pollInFlight = true;
  try {
    const delivery = await claimCurrentDelivery();
    if (!delivery) {
      return;
    }

    try {
      const host = await getCurrentCodexRpcHost();
      const result = await deliverViaCodexRpc(host, delivery);
      await acknowledgeDelivery(delivery.id);
      console.log(JSON.stringify({
        ok: true,
        delivery_id: delivery.id,
        host_id: HOST_ID,
        thread_id: delivery.thread_id,
        mode: result.mode
      }));
    } catch (error) {
      await releaseDelivery(delivery.id);
      throw error;
    }
  } catch (error) {
    console.error("Codex RPC delivery consume failed:", error);
  } finally {
    pollInFlight = false;
  }
}

function startPollLoop(): void {
  const intervalMs = Math.max(2, DELIVERY_POLL_SECONDS) * 1000;
  void consumeOnce();
  pollTimer = setInterval(() => {
    void consumeOnce();
  }, intervalMs);
  pollTimer.unref?.();
}

function stopPollLoop(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function main(): Promise<void> {
  if (CONSUME_ONCE) {
    await consumeOnce();
    return;
  }
  startPollLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopPollLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopPollLoop();
  console.error(error);
  process.exit(1);
});
