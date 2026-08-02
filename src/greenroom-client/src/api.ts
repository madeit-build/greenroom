import type { Diagnostics } from "./diagnostics.js";
import type {
  IdentityRecord, MessageIntent, MessageRecord, PresenceRecord,
  ThreadDetail, ThreadMessagesAfterResponse, ThreadRecord,
} from "./types.js";

export interface ApiOptions {
  apiBaseUrl: string;
  handle: string;
  token: string;
  // Optional: every non-2xx response logs `api.error` with the method, the
  // path, and the status here -- never the headers (the bearer token rides
  // one of them), and never a response body (a mint success's body IS the
  // credential). Same pattern as SocketOptions.diagnostics in socket.ts.
  diagnostics?: Diagnostics;
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly detail: unknown) {
    super(`Greenroom API responded ${status}`);
    this.name = "ApiError";
  }
}

// `path` is logged on failure; it never includes the apiBaseUrl (which can
// itself vary by environment) and always has its query string stripped, so
// a query value that happens to look sensitive can never end up in a log
// line by accident even though none currently is.
async function request<T>(
  url: string, path: string, init: RequestInit, options?: ApiOptions, diagnostics?: Diagnostics
): Promise<T> {
  const headers = new Headers(init.headers);
  if (options) {
    headers.set("X-Identity-Handle", options.handle);
    headers.set("X-Identity-Token", options.token);
  }
  if (init.body !== undefined) headers.set("content-type", "application/json");

  const response = await fetch(url, { ...init, headers });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    (diagnostics ?? options?.diagnostics)?.log("api.error", {
      method: init.method ?? "GET",
      path: path.split("?")[0],
      status: response.status,
    });
    throw new ApiError(response.status, (payload as { detail?: unknown } | null)?.detail ?? payload);
  }
  return payload as T;
}

export async function mintIdentity(
  apiBaseUrl: string, displayName: string, diagnostics?: Diagnostics
): Promise<IdentityRecord & { credential: string }> {
  // Deliberately unauthenticated: minting is how the first handle comes into
  // existence (see src/agent_collab/main.py:218). No ApiOptions here, so
  // there is nowhere for a caller to smuggle identity headers onto this
  // call even by accident.
  return request(`${apiBaseUrl}/identities`, "/identities", {
    method: "POST",
    body: JSON.stringify({ display_name: displayName }),
  }, undefined, diagnostics);
}

// Deliberately unauthenticated, same reasoning as mintIdentity above: a
// human running `greenroom doctor` against a server they cannot yet prove an
// identity to still needs to know whether it is even reachable at all.
export async function getHealth(apiBaseUrl: string, diagnostics?: Diagnostics): Promise<void> {
  await request(`${apiBaseUrl}/health`, "/health", { method: "GET" }, undefined, diagnostics);
}

// Also deliberately unauthenticated -- whether reads are open is exactly the
// fact a caller with no working credential yet needs, to tell "no credential"
// apart from "reads are closed and I have no proof of identity".
export async function getSessionConfig(
  apiBaseUrl: string, diagnostics?: Diagnostics
): Promise<{ anon_read: boolean }> {
  return request(`${apiBaseUrl}/session/config`, "/session/config", { method: "GET" }, undefined, diagnostics);
}

// GET /identities, with an identity presented only when one is configured --
// unlike every other authenticated call in this file, the caller (roster.ts)
// may not have one at all. Reads close behind proof by default
// (AGENT_COLLAB_ANON_READ=false): send X-Identity-* headers when both handle
// and token are present, and fetch unauthenticated otherwise, which only
// succeeds under ANON_READ.
export async function getIdentities(
  apiBaseUrl: string,
  identityHandle?: string | null,
  identityToken?: string | null,
  diagnostics?: Diagnostics,
): Promise<IdentityRecord[]> {
  const options: ApiOptions | undefined =
    identityHandle && identityToken
      ? { apiBaseUrl, handle: identityHandle, token: identityToken, diagnostics }
      : undefined;
  return request(`${apiBaseUrl}/identities`, "/identities", { method: "GET" }, options, diagnostics);
}

export async function listPresence(o: ApiOptions): Promise<PresenceRecord[]> {
  return request(`${o.apiBaseUrl}/presence`, "/presence", { method: "GET" }, o);
}

export async function listThreads(o: ApiOptions): Promise<ThreadRecord[]> {
  return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "GET" }, o);
}

export async function getThread(o: ApiOptions, threadId: string): Promise<ThreadDetail> {
  const path = `/threads/${encodeURIComponent(threadId)}`;
  return request(`${o.apiBaseUrl}${path}`, path, { method: "GET" }, o);
}

export async function listMessagesAfter(
  o: ApiOptions, threadId: string, after?: string | null
): Promise<ThreadMessagesAfterResponse> {
  const query = after ? `?after=${encodeURIComponent(after)}&limit=200` : "?limit=200";
  const path = `/threads/${encodeURIComponent(threadId)}/messages`;
  return request(`${o.apiBaseUrl}${path}${query}`, path, { method: "GET" }, o);
}

export async function postMessage(
  o: ApiOptions, threadId: string,
  body: { details: string; summary?: string | null; intent: MessageIntent }
): Promise<MessageRecord> {
  const path = `/threads/${encodeURIComponent(threadId)}/messages`;
  return request(`${o.apiBaseUrl}${path}`, path, {
    method: "POST", body: JSON.stringify(body),
  }, o);
}

export async function createThread(o: ApiOptions, body: { topic: string; summary: string }): Promise<ThreadRecord> {
  return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "POST", body: JSON.stringify(body) }, o);
}

export async function decideThread(o: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord> {
  // /decision, not /resolve -- the latter is deprecated (main.py:788).
  const path = `/threads/${encodeURIComponent(threadId)}/decision`;
  return request(`${o.apiBaseUrl}${path}`, path, {
    method: "POST", body: JSON.stringify({ message_id: messageId }),
  }, o);
}

export async function markThreadRead(o: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void> {
  // The cursor is a query param on this endpoint, not a body (main.py:832).
  const query = lastReadMessageId ? `?last_read_message_id=${encodeURIComponent(lastReadMessageId)}` : "";
  const path = `/threads/${encodeURIComponent(threadId)}/read`;
  await request(`${o.apiBaseUrl}${path}${query}`, path, { method: "POST" }, o);
}
