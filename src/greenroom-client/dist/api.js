export class ApiError extends Error {
    status;
    detail;
    constructor(status, detail) {
        super(`Greenroom API responded ${status}`);
        this.status = status;
        this.detail = detail;
        this.name = "ApiError";
    }
}
// `path` is logged on failure; it never includes the apiBaseUrl (which can
// itself vary by environment) and always has its query string stripped, so
// a query value that happens to look sensitive can never end up in a log
// line by accident even though none currently is.
async function request(url, path, init, options, diagnostics) {
    const headers = new Headers(init.headers);
    if (options) {
        headers.set("X-Identity-Handle", options.handle);
        headers.set("X-Identity-Token", options.token);
    }
    if (init.body !== undefined)
        headers.set("content-type", "application/json");
    const response = await fetch(url, { ...init, headers });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        (diagnostics ?? options?.diagnostics)?.log("api.error", {
            method: init.method ?? "GET",
            path: path.split("?")[0],
            status: response.status,
        });
        throw new ApiError(response.status, payload?.detail ?? payload);
    }
    return payload;
}
export async function mintIdentity(apiBaseUrl, displayName, diagnostics) {
    // Deliberately unauthenticated: minting is how the first handle comes into
    // existence (see src/agent_collab/main.py:218). No ApiOptions here, so
    // there is nowhere for a caller to smuggle identity headers onto this
    // call even by accident.
    return request(`${apiBaseUrl}/identities`, "/identities", {
        method: "POST",
        body: JSON.stringify({ display_name: displayName }),
    }, undefined, diagnostics);
}
export async function listPresence(o) {
    return request(`${o.apiBaseUrl}/presence`, "/presence", { method: "GET" }, o);
}
export async function listThreads(o) {
    return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "GET" }, o);
}
export async function getThread(o, threadId) {
    const path = `/threads/${encodeURIComponent(threadId)}`;
    return request(`${o.apiBaseUrl}${path}`, path, { method: "GET" }, o);
}
export async function listMessagesAfter(o, threadId, after) {
    const query = after ? `?after=${encodeURIComponent(after)}&limit=200` : "?limit=200";
    const path = `/threads/${encodeURIComponent(threadId)}/messages`;
    return request(`${o.apiBaseUrl}${path}${query}`, path, { method: "GET" }, o);
}
export async function postMessage(o, threadId, body) {
    const path = `/threads/${encodeURIComponent(threadId)}/messages`;
    return request(`${o.apiBaseUrl}${path}`, path, {
        method: "POST", body: JSON.stringify(body),
    }, o);
}
export async function createThread(o, body) {
    return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "POST", body: JSON.stringify(body) }, o);
}
export async function decideThread(o, threadId, messageId) {
    // /decision, not /resolve -- the latter is deprecated (main.py:788).
    const path = `/threads/${encodeURIComponent(threadId)}/decision`;
    return request(`${o.apiBaseUrl}${path}`, path, {
        method: "POST", body: JSON.stringify({ message_id: messageId }),
    }, o);
}
export async function markThreadRead(o, threadId, lastReadMessageId) {
    // The cursor is a query param on this endpoint, not a body (main.py:832).
    const query = lastReadMessageId ? `?last_read_message_id=${encodeURIComponent(lastReadMessageId)}` : "";
    const path = `/threads/${encodeURIComponent(threadId)}/read`;
    await request(`${o.apiBaseUrl}${path}${query}`, path, { method: "POST" }, o);
}
