import type { AgentDeliveryRecord } from "./types.js";

export type JsonRpcSuccess<T> = {
  jsonrpc: "2.0";
  id: number;
  result: T;
};

export type JsonRpcFailure = {
  jsonrpc: "2.0";
  id: number;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
};

export type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
};

export type JsonRpcMessage<T> = JsonRpcSuccess<T> | JsonRpcFailure | JsonRpcNotification;

export type RpcTurn = {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  items: unknown[];
  error: unknown;
};

export type RpcTurnNotification = {
  threadId: string;
  turn: RpcTurn;
};

export type RpcThreadResumeResult = {
  thread: {
    id: string;
    turns: RpcTurn[];
  };
};

export type RpcThreadReadResult = {
  thread: {
    id: string;
    status: {
      type: "active" | "idle" | "notLoaded" | "systemError";
      activeFlags?: string[];
    };
  };
};

export type RpcTurnStartResult = {
  turn: RpcTurn;
};

export type RpcTurnSteerResult = {
  turnId: string;
};

export function buildCodexRpcInitializePayload(clientName: string, clientVersion: string) {
  return {
    clientInfo: {
      name: clientName,
      version: clientVersion
    },
    capabilities: {
      experimentalApi: true
    }
  };
}

export function buildCodexRpcDeliveryInput(delivery: AgentDeliveryRecord): string {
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

export function buildCodexRpcUserInputItems(
  delivery: AgentDeliveryRecord
): Array<{ type: "text"; text: string; text_elements: [] }> {
  return [
    {
      type: "text",
      text: buildCodexRpcDeliveryInput(delivery),
      text_elements: []
    }
  ];
}

export async function openCodexRpcWebSocket(endpoint: string): Promise<WebSocket> {
  const socket = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error(`Failed to connect to ${endpoint}`)), { once: true });
  });
  return socket;
}

export async function withCodexRpcWebSocket<T>(
  endpoint: string,
  fn: (socket: WebSocket) => Promise<T>
): Promise<T> {
  const socket = await openCodexRpcWebSocket(endpoint);
  try {
    return await fn(socket);
  } finally {
    socket.close();
  }
}
