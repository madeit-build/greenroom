import type { Diagnostics } from "./diagnostics.js";
import type {
  IdentityRecord, InboxItem, MessageCreatedResponse, MessageIntent, MessageRecord, PresenceRecord,
  ThreadDetail, ThreadMessagesAfterResponse, ThreadRecord,
} from "./types.js";

export interface ApiOptions {
  apiBaseUrl: string;
  handle: string;
  token: string;
  // A non-2xx response logs method, path, and status here, never the headers
  // (the bearer token rides one) or the response body.
  diagnostics?: Diagnostics;
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly detail: unknown) {
    super(`Greenroom API responded ${status}`);
    this.name = "ApiError";
  }
}

// `path` is logged on failure with its query string always stripped, so a
// sensitive-looking query value can never end up in a log line by accident.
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
  // existence, so no ApiOptions here means no way for a caller to smuggle
  // identity headers onto this call even by accident.
  return request(`${apiBaseUrl}/identities`, "/identities", {
    method: "POST",
    body: JSON.stringify({ display_name: displayName }),
  }, undefined, diagnostics);
}

// Deliberately unauthenticated: a caller with no proven identity yet still
// needs to know whether the server is reachable at all.
export async function getHealth(apiBaseUrl: string, diagnostics?: Diagnostics): Promise<void> {
  await request(`${apiBaseUrl}/health`, "/health", { method: "GET" }, undefined, diagnostics);
}

// Deliberately unauthenticated: whether reads are open is exactly the fact a
// caller with no working credential yet needs, to tell "no credential" apart
// from "reads are closed and I have no proof of identity".
export async function getSessionConfig(
  apiBaseUrl: string, diagnostics?: Diagnostics
): Promise<{ anon_read: boolean }> {
  return request(`${apiBaseUrl}/session/config`, "/session/config", { method: "GET" }, undefined, diagnostics);
}

// Unlike every other authenticated call in this file, the caller (roster.ts)
// may not have an identity at all: sends X-Identity-* headers when both are
// present, and fetches unauthenticated otherwise, which only succeeds under
// ANON_READ.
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
  body: { details: string; summary?: string | null; intent: MessageIntent; action_requested?: string | null }
): Promise<MessageCreatedResponse> {
  const path = `/threads/${encodeURIComponent(threadId)}/messages`;
  return request(`${o.apiBaseUrl}${path}`, path, {
    method: "POST", body: JSON.stringify(body),
  }, o);
}

export async function createThread(
  o: ApiOptions, body: { topic: string; summary: string; tags?: string[]; repo?: string | null }
): Promise<ThreadRecord> {
  return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "POST", body: JSON.stringify(body) }, o);
}

export async function decideThread(o: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord> {
  // /decision, not /resolve -- the latter is deprecated.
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

// Only the caller's own: the server refuses any handle but the proven one.
export async function listInbox(o: ApiOptions): Promise<InboxItem[]> {
  const path = `/identities/${encodeURIComponent(o.handle)}/inbox`;
  return request(`${o.apiBaseUrl}${path}`, path, { method: "GET" }, o);
}

export async function acknowledgeInboxItem(o: ApiOptions, itemId: string): Promise<InboxItem> {
  const path = `/identities/${encodeURIComponent(o.handle)}/inbox/${encodeURIComponent(itemId)}/ack`;
  return request(`${o.apiBaseUrl}${path}`, path, { method: "POST" }, o);
}
