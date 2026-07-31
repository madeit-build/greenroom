// `handle` is the opaque agt_ identity handle resolved by identity.ts; it is
// null until that resolution completes (or if the server is unreachable), in
// which case requests simply go out without X-Identity-Handle and the
// backend rejects them with 400 until the browser has a handle.
export interface Identity { handle: string | null; token: string; }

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
  if (identity?.handle) merged.set("X-Identity-Handle", identity.handle);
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
  identityRoster: () => ["identities", "roster"] as const,
  bridgeStatus: () => ["bridge", "status"] as const,
  bridgeConfig: (agent: string) => ["bridge", "config", agent] as const,
  bridgeEvents: (agent: string) => ["bridge", "events", agent] as const,
};
