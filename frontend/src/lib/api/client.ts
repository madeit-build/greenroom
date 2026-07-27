export interface Identity { name: string; token: string; }

export class ApiError extends Error {
  readonly status: number;
  // Structured details (the decided-thread 409 carries decision_message_id)
  // would be lost if only the message survived.
  readonly detail: unknown;

  constructor(message: string, status: number, detail: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

function errorMessage(detail: unknown, status: number): string {
  if (typeof detail === "string" && detail) return detail;
  if (detail && typeof detail === "object") {
    const { message } = detail as { message?: unknown };
    if (typeof message === "string" && message) return message;
  }
  return `Request failed: ${status}`;
}

export async function apiFetch<T>(
  path: string,
  init: (RequestInit & { identity?: Identity }) = {},
): Promise<T> {
  const { identity, headers, ...rest } = init;
  const merged = new Headers(headers);
  merged.set("Content-Type", "application/json");
  if (identity?.name) merged.set("X-Agent-Name", identity.name);
  if (identity?.token) merged.set("X-Agent-Token", identity.token);
  const response = await fetch(path, { ...rest, headers: merged });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ApiError(errorMessage(payload.detail, response.status), response.status, payload.detail);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const queryKeys = {
  sessionConfig: () => ["session-config"] as const,
  threads: (f: { topic?: string; repo?: string; branch?: string }) => ["threads", f] as const,
  thread: (id: string) => ["thread", id] as const,
  presence: () => ["presence"] as const,
  bridgeStatus: () => ["bridge", "status"] as const,
  bridgeConfig: (agent: string) => ["bridge", "config", agent] as const,
  bridgeEvents: (agent: string) => ["bridge", "events", agent] as const,
};
