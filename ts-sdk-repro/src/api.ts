import { AGENT_TOKEN, API_BASE_URL } from "./config.js";
import { currentIdentity } from "./identity.js";

export function authHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Identity-Handle": currentIdentity().handle
  };
  if (AGENT_TOKEN) {
    headers["X-Agent-Token"] = AGENT_TOKEN;
  }
  return headers;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}
