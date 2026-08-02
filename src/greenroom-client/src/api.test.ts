import { afterEach, expect, test, vi } from "vitest";
import { ApiError, createThread, decideThread, markThreadRead, mintIdentity, postMessage } from "./api.js";
import type { DiagnosticEvent, Diagnostics } from "./diagnostics.js";

const OPTIONS = { apiBaseUrl: "http://127.0.0.1:8060", handle: "h-1", token: "grt_abc" };

// The two params are unused by the implementation (every test's own
// assertions read them back out of `spy.mock.calls` instead), but their
// presence in the signature is what matters here: an implementation
// declared with no parameters infers `spy.mock.calls[N]` as the empty
// tuple `[]`, which makes every `spy.mock.calls[0][1]`/destructuring cast
// below a compile error (indexing past an empty tuple, or casting `[]` to
// a populated one) the moment tests are typechecked instead of merely run.
function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async (_url?: string, _init?: RequestInit) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

// A minimal Diagnostics double, matching the pattern socket.test.ts uses for
// the same interface -- records what was logged instead of touching disk.
function fakeDiagnostics(): { diagnostics: Diagnostics; events: DiagnosticEvent[] } {
  const events: DiagnosticEvent[] = [];
  return {
    diagnostics: {
      log(kind, detail) {
        events.push({ at: new Date().toISOString(), kind, ...(detail ? { detail } : {}) });
      },
      tail(count) {
        return events.slice(-count);
      },
    },
    events,
  };
}

test("sends identity headers on authenticated calls", async () => {
  const spy = mockFetch(200, { id: "m-1" });
  await postMessage(OPTIONS, "t-1", { details: "hi", intent: "fyi" });
  const init = spy.mock.calls[0][1] as RequestInit;
  const headers = new Headers(init.headers);
  expect(headers.get("X-Identity-Handle")).toBe("h-1");
  expect(headers.get("X-Identity-Token")).toBe("grt_abc");
});

test("mint sends display_name and no identity headers", async () => {
  const spy = mockFetch(200, { handle: "h-9", credential: "grt_new" });
  const result = await mintIdentity("http://127.0.0.1:8060", "matt");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/identities");
  expect(JSON.parse(String(init.body))).toEqual({ display_name: "matt" });
  expect(new Headers(init.headers).has("X-Identity-Token")).toBe(false);
  expect(result.credential).toBe("grt_new");
});

test("the read cursor rides a query param, not a body", async () => {
  const spy = mockFetch(200, {});
  await markThreadRead(OPTIONS, "t-1", "m-5");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/threads/t-1/read?last_read_message_id=m-5");
  expect(init.body).toBeUndefined();
});

test("decide posts message_id to /decision, not the deprecated /resolve", async () => {
  const spy = mockFetch(200, { id: "t-1" });
  await decideThread(OPTIONS, "t-1", "m-5");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/threads/t-1/decision");
  expect(JSON.parse(String(init.body))).toEqual({ message_id: "m-5" });
});

test("createThread sends topic and the required summary", async () => {
  const spy = mockFetch(200, { id: "t-2" });
  await createThread(OPTIONS, { topic: "port conflict", summary: "which port?" });
  const init = spy.mock.calls[0][1] as RequestInit;
  expect(JSON.parse(String(init.body))).toEqual({ topic: "port conflict", summary: "which port?" });
});

test("raises ApiError carrying status and detail on 422", async () => {
  mockFetch(422, { detail: "A handoff cannot be sent to @all or @here. Name one agent." });
  await expect(postMessage(OPTIONS, "t-1", { details: "@all go", intent: "handoff" }))
    .rejects.toMatchObject({ status: 422, detail: "A handoff cannot be sent to @all or @here. Name one agent." });
});

// The 409 for a decided thread carries a structured detail (see
// src/agent_collab/main.py:717-721: `detail={"message": ..., "decision_message_id": ...}`),
// not a string. A caller resolving "you tried to reply on a decided thread"
// into "here's the decision message" needs decision_message_id to survive
// as a real field, not get flattened into a string anywhere along the way.
test("raises ApiError on 409 for a decided thread, preserving the structured detail", async () => {
  mockFetch(409, { detail: { message: "Thread is decided.", decision_message_id: "m-3" } });
  await expect(postMessage(OPTIONS, "t-1", { details: "late", intent: "fyi" }))
    .rejects.toMatchObject({
      status: 409,
      detail: { message: "Thread is decided.", decision_message_id: "m-3" },
    });
});

test("logs api.error with the method, path, and status on a non-2xx response", async () => {
  mockFetch(422, { detail: "A handoff cannot be sent to @all or @here. Name one agent." });
  const { diagnostics, events } = fakeDiagnostics();
  await expect(postMessage({ ...OPTIONS, diagnostics }, "t-1", { details: "@all go", intent: "handoff" }))
    .rejects.toBeInstanceOf(ApiError);
  expect(events).toHaveLength(1);
  expect(events[0].kind).toBe("api.error");
  expect(events[0].detail).toEqual({ method: "POST", path: "/threads/t-1/messages", status: 422 });
});

test("does not log anything to diagnostics on a 2xx response", async () => {
  mockFetch(200, { id: "m-1" });
  const { diagnostics, events } = fakeDiagnostics();
  await postMessage({ ...OPTIONS, diagnostics }, "t-1", { details: "hi", intent: "fyi" });
  expect(events).toHaveLength(0);
});

// mintIdentity has no ApiOptions to carry a diagnostics sink (it is
// deliberately unauthenticated), but the Interfaces contract still says
// "every non-2xx logs api.error" -- so it takes its own optional diagnostics
// parameter. The log must never carry the response body: on a *successful*
// mint that body is the freshly issued bearer credential.
test("mint logs api.error on a non-2xx response, without the credential-bearing body", async () => {
  mockFetch(409, { detail: "Display name already taken." });
  const { diagnostics, events } = fakeDiagnostics();
  await expect(mintIdentity("http://127.0.0.1:8060", "matt", diagnostics)).rejects.toBeInstanceOf(ApiError);
  expect(events).toHaveLength(1);
  expect(events[0].detail).toEqual({ method: "POST", path: "/identities", status: 409 });
  expect(JSON.stringify(events)).not.toContain("Display name already taken");
});

test("never logs a body on a successful mint, since the body is the credential", async () => {
  mockFetch(200, { handle: "h-9", credential: "grt_new" });
  const { diagnostics, events } = fakeDiagnostics();
  await mintIdentity("http://127.0.0.1:8060", "matt", diagnostics);
  expect(events).toHaveLength(0);
});

test("never puts headers or the raw token into a diagnostics event", async () => {
  mockFetch(500, { detail: "boom" });
  const { diagnostics, events } = fakeDiagnostics();
  await expect(postMessage({ ...OPTIONS, diagnostics }, "t-1", { details: "hi", intent: "fyi" }))
    .rejects.toBeInstanceOf(ApiError);
  expect(JSON.stringify(events)).not.toContain("grt_abc");
  expect(JSON.stringify(events)).not.toContain("X-Identity-Token");
});
