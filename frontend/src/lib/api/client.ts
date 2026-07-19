export interface Identity { name: string; token: string; }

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
    throw new Error(payload.detail ?? `Request failed: ${response.status}`);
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
