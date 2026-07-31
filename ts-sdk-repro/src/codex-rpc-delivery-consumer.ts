import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity, resolveIdentityForSlot } from "./identity.js";
import { deriveSlot, workspacePath } from "./slot.js";
import {
  DELIVERY_MODE_START,
  DELIVERY_MODE_STEER,
  CAPABILITY_RESUME,
  CAPABILITY_STEER,
  CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER,
  HOST_TYPE_CODEX_RPC,
  STATE_WAITING_ON_APPROVAL,
  TRANSPORT_WEBSOCKET,
} from "./constants.js";
import {
  buildCodexRpcInitializePayload,
  buildCodexRpcUserInputItems,
  type JsonRpcMessage,
  withCodexRpcWebSocket
} from "./codex-rpc.js";
import { runPollingConsumer, withInFlightGuard } from "./consumer-runner.js";
import { parseBooleanEnv, parseIntegerEnv, requiredEnv } from "./env.js";
import {
  acknowledgeDeliveryForHost,
  claimDeliveryForHost,
  releaseDeliveryForHost
} from "./helpers.js";
import type { AgentDeliveryRecord, CodexRpcHostMetadata, HostRegistrationRecord } from "./types.js";

const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_DELIVERY_POLL_SECONDS", 5);
const CONSUME_ONCE = parseBooleanEnv("AGENT_COLLAB_CODEX_RPC_CONSUME_ONCE", false);
const HOST_ID = requiredEnv("AGENT_COLLAB_CODEX_RPC_HOST_ID");
const CLIENT_NAME = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_NAME ?? "agent-collab-codex-rpc";
const CLIENT_VERSION = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_VERSION ?? "0.1.0";
const PREFERRED_MODE = process.env.AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE ?? "auto";

let stopPolling: (() => void) | null = null;
let nextRequestId = 1;

function asCodexRpcMetadata(host: HostRegistrationRecord): CodexRpcHostMetadata {
  return host.metadata as CodexRpcHostMetadata;
}

function isWaitingOnApproval(metadata: CodexRpcHostMetadata): boolean {
  return metadata.thread_active_flags?.includes(STATE_WAITING_ON_APPROVAL) ?? false;
}

function selectDeliveryMode(
  host: HostRegistrationRecord,
  metadata: CodexRpcHostMetadata,
  delivery: AgentDeliveryRecord
): typeof DELIVERY_MODE_START | typeof DELIVERY_MODE_STEER {
  if (
    delivery.required_capabilities.includes(CAPABILITY_RESUME) &&
    metadata.session_topology === CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER
  ) {
    throw new Error(
      `codex-rpc host ${host.host_id} uses shared-app-server topology and cannot satisfy resume-required delivery ${delivery.id}`
    );
  }

  const approvalBlocked = isWaitingOnApproval(metadata);
  const canSteer = host.capabilities.includes(CAPABILITY_STEER) && Boolean(metadata.active_turn_id) && !approvalBlocked;
  if (delivery.required_capabilities.includes(CAPABILITY_STEER) && !canSteer) {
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
    return DELIVERY_MODE_START;
  }
  if (PREFERRED_MODE === CAPABILITY_STEER && canSteer) {
    return DELIVERY_MODE_STEER;
  }
  if (canSteer) {
    return DELIVERY_MODE_STEER;
  }
  return DELIVERY_MODE_START;
}

async function listHosts(): Promise<HostRegistrationRecord[]> {
  return apiFetch<HostRegistrationRecord[]>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hosts`, {
    headers: authHeaders()
  });
}

async function getCurrentCodexRpcHost(): Promise<HostRegistrationRecord> {
  const hosts = await listHosts();
  const host = hosts.find((candidate) => candidate.host_id === HOST_ID);
  if (!host) {
    throw new Error(`No host registration found for host_id=${HOST_ID}`);
  }
  if (host.host_type !== HOST_TYPE_CODEX_RPC) {
    throw new Error(`Host ${HOST_ID} is ${host.host_type}, expected codex-rpc`);
  }
  return host;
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

async function deliverViaCodexRpc(host: HostRegistrationRecord, delivery: AgentDeliveryRecord): Promise<{ mode: string }> {
  const metadata = asCodexRpcMetadata(host);
  if (!metadata.endpoint) {
    throw new Error(`codex-rpc host ${host.host_id} is missing metadata.endpoint`);
  }
  if (metadata.transport !== TRANSPORT_WEBSOCKET) {
    throw new Error(`codex-rpc delivery executor currently supports websocket transport only, got ${metadata.transport}`);
  }

  return withCodexRpcWebSocket(metadata.endpoint, async (socket) => {
    await sendJsonRpc(socket, "initialize", buildCodexRpcInitializePayload(CLIENT_NAME, CLIENT_VERSION));

    const input = buildCodexRpcUserInputItems(delivery);
    const mode = selectDeliveryMode(host, metadata, delivery);

    if (mode === DELIVERY_MODE_STEER) {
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

const consumeOnce = withInFlightGuard(async (): Promise<void> => {
  try {
    const delivery = await claimDeliveryForHost(currentIdentity().handle, HOST_ID);
    if (!delivery) {
      return;
    }

    try {
      const host = await getCurrentCodexRpcHost();
      const result = await deliverViaCodexRpc(host, delivery);
      await acknowledgeDeliveryForHost(currentIdentity().handle, HOST_ID, delivery.id);
      console.log(JSON.stringify({
        ok: true,
        delivery_id: delivery.id,
        host_id: HOST_ID,
        thread_id: delivery.thread_id,
        mode: result.mode
      }));
    } catch (error) {
      await releaseDeliveryForHost(currentIdentity().handle, HOST_ID, delivery.id);
      throw error;
    }
  } catch (error) {
    console.error("Codex RPC delivery consume failed:", error);
  }
});

function startPollLoop(): void {
  stopPolling = runPollingConsumer(consumeOnce, DELIVERY_POLL_SECONDS);
}

function stopPollLoop(): void {
  if (stopPolling) {
    stopPolling();
    stopPolling = null;
  }
}

async function main(): Promise<void> {
  await resolveIdentityForSlot(deriveSlot(workspacePath(), "codex"));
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
