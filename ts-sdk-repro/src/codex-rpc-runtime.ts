import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import type {
  AgentDeliveryRecord,
  CodexRpcHostMetadata,
  CodexRpcSessionTopology,
  CodexRpcThreadStatus,
  CodexRpcTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

const HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_HEARTBEAT_SECONDS", 30);
const DELIVERY_POLL_SECONDS = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_DELIVERY_POLL_SECONDS", 5);
const HOST_ID = process.env.AGENT_COLLAB_CODEX_RPC_HOST_ID ?? `codex-rpc-${AGENT_NAME}-${process.pid}`;
const DISPLAY_NAME = process.env.AGENT_COLLAB_CODEX_RPC_DISPLAY_NAME ?? `${AGENT_NAME} Codex RPC`;
const PRIORITY = parseIntegerEnv("AGENT_COLLAB_CODEX_RPC_PRIORITY", 150);
const CLIENT = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT ?? "codex-tui";
const TRANSPORT = (process.env.AGENT_COLLAB_CODEX_RPC_TRANSPORT ?? "websocket") as CodexRpcTransport;
const SESSION_TOPOLOGY = (process.env.AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY ?? "shared-app-server") as CodexRpcSessionTopology;
const THREAD_ID = requiredEnv("AGENT_COLLAB_CODEX_RPC_THREAD_ID");
const ENDPOINT = requiredEnv("AGENT_COLLAB_CODEX_RPC_ENDPOINT");
const CLIENT_NAME = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_NAME ?? "agent-collab-codex-rpc";
const CLIENT_VERSION = process.env.AGENT_COLLAB_CODEX_RPC_CLIENT_VERSION ?? "0.1.0";
const PREFERRED_MODE = process.env.AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE ?? "auto";
const RUNTIME_ONCE = process.env.AGENT_COLLAB_CODEX_RPC_RUNTIME_ONCE === "true";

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

type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
};

type JsonRpcMessage<T> = JsonRpcSuccess<T> | JsonRpcFailure | JsonRpcNotification;

type RpcTurn = {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  items: unknown[];
  error: unknown;
};

type RpcTurnNotification = {
  threadId: string;
  turn: RpcTurn;
};

type RpcThreadResumeResult = {
  thread: {
    id: string;
    turns: RpcTurn[];
  };
};

type RpcThreadReadResult = {
  thread: {
    id: string;
    status: {
      type: "active" | "idle" | "notLoaded" | "systemError";
      activeFlags?: string[];
    };
  };
};

type RpcTurnStartResult = {
  turn: RpcTurn;
};

type RpcTurnSteerResult = {
  turnId: string;
};

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};

type RuntimeState = {
  threadStatus: CodexRpcThreadStatus;
  threadActiveFlags: string[];
  activeTurnId?: string;
};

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

function optionalStringEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function optionalIntegerEnv(name: string): number | undefined {
  const rawValue = process.env[name]?.trim();
  if (!rawValue) {
    return undefined;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`${name} must be an integer`);
  }
  return parsed;
}

function buildMetadata(state: RuntimeState): CodexRpcHostMetadata {
  return {
    client: CLIENT,
    transport: TRANSPORT,
    session_topology: SESSION_TOPOLOGY,
    thread_id: THREAD_ID,
    endpoint: ENDPOINT,
    thread_status: state.threadStatus,
    thread_active_flags: state.threadActiveFlags,
    active_turn_id: state.activeTurnId,
    rollout_path: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_ROLLOUT_PATH"),
    pid: optionalIntegerEnv("AGENT_COLLAB_CODEX_RPC_PID") ?? process.pid,
    tty: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_TTY"),
    cwd: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_CWD") ?? process.cwd(),
    model: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_MODEL"),
    reasoning_effort: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_REASONING_EFFORT")
  };
}

function defaultCapabilities(metadata: CodexRpcHostMetadata): HostCapability[] {
  if (metadata.session_topology === "shared-app-server") {
    return ["notify", "claim", "acknowledge", "steer", "interrupt"];
  }
  return ["notify", "claim", "acknowledge"];
}

function parseCapabilities(metadata: CodexRpcHostMetadata): HostCapability[] {
  const rawValue = optionalStringEnv("AGENT_COLLAB_CODEX_RPC_CAPABILITIES");
  if (!rawValue) {
    return defaultCapabilities(metadata);
  }
  return rawValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as HostCapability[];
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

function isWaitingOnApproval(threadActiveFlags: string[]): boolean {
  return threadActiveFlags.includes("waitingOnApproval");
}

function selectDeliveryMode(
  host: HostRegistrationRecord,
  activeTurnId: string | undefined,
  threadActiveFlags: string[],
  delivery: AgentDeliveryRecord
): "start" | "steer" {
  if (delivery.required_capabilities.includes("resume")) {
    throw new Error(
      `codex-rpc shared runtime cannot satisfy resume-required delivery ${delivery.id}`
    );
  }

  const approvalBlocked = isWaitingOnApproval(threadActiveFlags);
  const canSteer = host.capabilities.includes("steer") && Boolean(activeTurnId) && !approvalBlocked;
  if (delivery.required_capabilities.includes("steer") && !canSteer) {
    if (approvalBlocked) {
      throw new Error(
        `codex-rpc runtime cannot satisfy steer-required delivery ${delivery.id} while thread is waitingOnApproval`
      );
    }
    throw new Error(
      `codex-rpc runtime cannot satisfy steer-required delivery ${delivery.id} without active_turn_id`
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

class CodexRpcRuntime {
  private readonly state: RuntimeState = {
    threadStatus: "unknown",
    threadActiveFlags: [],
    activeTurnId: optionalStringEnv("AGENT_COLLAB_CODEX_RPC_ACTIVE_TURN_ID")
  };

  private socket: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatFlushTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private nextRequestId = 1;
  private pendingRequests = new Map<number, PendingRequest>();
  private attachAttempted = false;

  async start(): Promise<void> {
    if (TRANSPORT !== "websocket") {
      throw new Error(`codex-rpc runtime currently supports websocket transport only, got ${TRANSPORT}`);
    }

    await this.connect();
    await this.sendHeartbeat("startup");

    if (RUNTIME_ONCE) {
      await this.consumeOnce();
      return;
    }

    this.startHeartbeatLoop();
    this.startPollLoop();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.heartbeatFlushTimer) {
      clearTimeout(this.heartbeatFlushTimer);
      this.heartbeatFlushTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    for (const pending of this.pendingRequests.values()) {
      pending.reject(new Error("Codex RPC runtime stopped"));
    }
    this.pendingRequests.clear();
  }

  private async connect(): Promise<void> {
    if (this.socket) {
      return;
    }

    const socket = new WebSocket(ENDPOINT);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Failed to connect to ${ENDPOINT}`)), { once: true });
    });

    socket.addEventListener("message", (event) => {
      this.handleMessage(event);
    });
    socket.addEventListener("close", () => {
      this.socket = null;
      this.attachAttempted = false;
    });

    this.socket = socket;
    await this.sendRequest("initialize", rpcInitializePayload());
    await this.attachToThread();
  }

  private handleMessage(event: MessageEvent<string>): void {
    const message = JSON.parse(event.data) as JsonRpcMessage<unknown>;
    if ("id" in message) {
      const pending = this.pendingRequests.get(message.id);
      if (!pending) {
        return;
      }
      this.pendingRequests.delete(message.id);
      if ("error" in message) {
        pending.reject(new Error(message.error.message));
        return;
      }
      pending.resolve(message.result);
      return;
    }

    this.handleNotification(message);
  }

  private handleNotification(message: JsonRpcNotification): void {
    if (message.method === "turn/started") {
      this.updateTurnState(message.params as RpcTurnNotification);
      return;
    }
    if (message.method === "turn/completed") {
      this.updateTurnState(message.params as RpcTurnNotification);
      return;
    }
    if (message.method === "thread/status/changed") {
      this.updateThreadStatus(
        message.params as {
          threadId: string;
          status: { type: "active" | "idle" | "notLoaded" | "systemError"; activeFlags?: string[] };
        }
      );
    }
  }

  private updateTurnState(notification: RpcTurnNotification): void {
    if (notification.threadId !== THREAD_ID) {
      return;
    }
    if (notification.turn.status === "inProgress") {
      this.state.threadStatus = "active";
      this.state.threadActiveFlags = [];
      this.state.activeTurnId = notification.turn.id;
      this.scheduleHeartbeatFlush();
      return;
    }
    if (this.state.activeTurnId === notification.turn.id) {
      this.state.activeTurnId = undefined;
    }
    this.state.threadStatus = "idle";
    this.state.threadActiveFlags = [];
    this.scheduleHeartbeatFlush();
  }

  private updateThreadStatus(
    notification: {
      threadId: string;
      status: { type: "active" | "idle" | "notLoaded" | "systemError"; activeFlags?: string[] };
    }
  ): void {
    if (notification.threadId !== THREAD_ID) {
      return;
    }
    this.state.threadStatus = notification.status.type === "active"
      ? "active"
      : notification.status.type === "idle"
        ? "idle"
        : "unknown";
    this.state.threadActiveFlags = notification.status.activeFlags ?? [];
    if (this.state.threadStatus !== "active") {
      this.state.activeTurnId = undefined;
      this.state.threadActiveFlags = [];
    }
    this.scheduleHeartbeatFlush();
  }

  private scheduleHeartbeatFlush(): void {
    if (RUNTIME_ONCE || this.heartbeatFlushTimer) {
      return;
    }

    this.heartbeatFlushTimer = setTimeout(() => {
      this.heartbeatFlushTimer = null;
      void this.sendHeartbeat("heartbeat").catch((error) => {
        console.error("Codex RPC heartbeat flush failed:", error);
      });
    }, 100);
    this.heartbeatFlushTimer.unref?.();
  }

  private async attachToThread(): Promise<void> {
    if (this.attachAttempted) {
      return;
    }
    this.attachAttempted = true;

    try {
      const response = await this.sendRequest<RpcThreadResumeResult>("thread/resume", {
        threadId: THREAD_ID
      });
      this.state.threadStatus = "idle";
      this.state.threadActiveFlags = [];
      const activeTurn = response.thread.turns.find((turn) => turn.status === "inProgress");
      this.state.activeTurnId = activeTurn?.id;
      if (activeTurn) {
        this.state.threadStatus = "active";
      }
    } catch (error) {
      console.warn(`Codex RPC runtime could not resume thread ${THREAD_ID}:`, error);
    }
  }

  private async refreshThreadState(): Promise<void> {
    try {
      const response = await this.sendRequest<RpcThreadReadResult>("thread/read", {
        threadId: THREAD_ID,
        includeTurns: false
      });
      this.updateThreadStatus({
        threadId: response.thread.id,
        status: response.thread.status
      });
    } catch {
      // Best effort only. Live notifications may still keep the runtime honest.
    }
  }

  private async sendRequest<T>(method: string, params?: unknown): Promise<T> {
    if (!this.socket) {
      throw new Error("Codex RPC socket is not connected");
    }

    const requestId = this.nextRequestId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      method,
      params
    });

    return new Promise<T>((resolve, reject) => {
      this.pendingRequests.set(requestId, { resolve, reject });
      this.socket?.send(payload);
    });
  }

  private async sendHeartbeat(mode: "startup" | "heartbeat"): Promise<void> {
    await this.attachToThread();
    await this.refreshThreadState();

    const metadata = buildMetadata(this.state);
    const capabilities = parseCapabilities(metadata);
    const record = await apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        host_id: HOST_ID,
        host_type: "codex-rpc",
        display_name: DISPLAY_NAME,
        capabilities,
        metadata,
        priority: PRIORITY
      })
    });

    console.log(JSON.stringify({
      ok: true,
      mode,
      host_id: record.host_id,
      thread_id: record.metadata["thread_id"],
      thread_status: record.metadata["thread_status"] ?? null,
      thread_active_flags: record.metadata["thread_active_flags"] ?? [],
      active_turn_id: record.metadata["active_turn_id"] ?? null,
      status: record.status,
      last_seen_at: record.last_seen_at
    }));
  }

  private startHeartbeatLoop(): void {
    const intervalMs = Math.max(5, HEARTBEAT_SECONDS) * 1000;
    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat("heartbeat").catch((error) => {
        console.error("Codex RPC heartbeat failed:", error);
      });
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private startPollLoop(): void {
    const intervalMs = Math.max(2, DELIVERY_POLL_SECONDS) * 1000;
    void this.consumeOnce();
    this.pollTimer = setInterval(() => {
      void this.consumeOnce();
    }, intervalMs);
    this.pollTimer.unref?.();
  }

  private async consumeOnce(): Promise<void> {
    if (this.pollInFlight) {
      return;
    }
    this.pollInFlight = true;
    try {
      const delivery = await claimCurrentDelivery();
      if (!delivery) {
        return;
      }

      try {
        const host = await getCurrentCodexRpcHost();
        const result = await this.deliver(host, delivery);
        await acknowledgeDelivery(delivery.id);
        console.log(JSON.stringify({
          ok: true,
          delivery_id: delivery.id,
          host_id: HOST_ID,
          thread_id: THREAD_ID,
          active_turn_id: this.state.activeTurnId ?? null,
          mode: result.mode
        }));
      } catch (error) {
        await releaseDelivery(delivery.id);
        throw error;
      }
    } catch (error) {
      console.error("Codex RPC delivery consume failed:", error);
    } finally {
      this.pollInFlight = false;
    }
  }

  private async deliver(host: HostRegistrationRecord, delivery: AgentDeliveryRecord): Promise<{ mode: string }> {
    const metadata = host.metadata as CodexRpcHostMetadata;
    if (metadata.thread_id !== THREAD_ID) {
      throw new Error(`Host ${host.host_id} thread mismatch: ${metadata.thread_id} != ${THREAD_ID}`);
    }
    const mode = selectDeliveryMode(host, this.state.activeTurnId, this.state.threadActiveFlags, delivery);
    const input = buildUserInputItems(delivery);

    if (mode === "steer") {
      const response = await this.sendRequest<RpcTurnSteerResult>("turn/steer", {
        threadId: THREAD_ID,
        expectedTurnId: this.state.activeTurnId,
        input
      });
      this.state.threadStatus = "active";
      this.state.activeTurnId = response.turnId || this.state.activeTurnId;
      this.scheduleHeartbeatFlush();
      return { mode };
    }

    const response = await this.sendRequest<RpcTurnStartResult>("turn/start", {
      threadId: THREAD_ID,
      input
    });
    this.updateTurnState({
      threadId: THREAD_ID,
      turn: response.turn
    });
    return { mode };
  }
}

const runtime = new CodexRpcRuntime();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    runtime.stop();
    process.exit(0);
  });
}

runtime.start().catch((error) => {
  runtime.stop();
  console.error(error);
  process.exit(1);
});
