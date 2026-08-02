import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { ApiError, apiFetch, onCredentialIssued, onUnauthorized } from "./client";

describe("apiFetch", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => {
    onCredentialIssued(null);
    onUnauthorized(null);
  });

  test("sends identity headers and parses JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await apiFetch<{ ok: boolean }>("/threads", {
      identity: { handle: "agt_1111111111111111", credential: "t" },
    });
    expect(result).toEqual({ ok: true });
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get("X-Identity-Handle")).toBe("agt_1111111111111111");
    expect(headers.get("X-Identity-Token")).toBe("t");
    // Exactly two headers travel identity proof now -- the legacy token
    // header this replaced is gone, not just renamed alongside it.
    expect(Array.from(headers.keys())).toEqual(
      expect.arrayContaining(["content-type", "x-identity-handle", "x-identity-token"]),
    );
    expect(Array.from(headers.keys())).toHaveLength(3);
  });

  test("omits X-Identity-Token entirely when there is no credential yet", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await apiFetch<{ ok: boolean }>("/threads", { identity: { handle: "agt_1111111111111111", credential: null } });
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.has("X-Identity-Token")).toBe(false);
  });

  test("captures an issued credential via the registered listener, success or failure", async () => {
    const listener = vi.fn();
    onCredentialIssued(listener);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "not found" }), {
          status: 404,
          headers: { "X-Identity-Credential-Issued": "grt_fresh" },
        }),
      ),
    );
    await expect(apiFetch("/threads/nope")).rejects.toThrow();
    expect(listener).toHaveBeenCalledWith("grt_fresh");
  });

  test("a 401 on a request that sent a token notifies the unauthorized listener", async () => {
    const listener = vi.fn();
    onUnauthorized(listener);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "nope" }), { status: 401 })));
    await expect(
      apiFetch("/threads", { identity: { handle: "agt_1111111111111111", credential: "dead" } }),
    ).rejects.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test("a 401 on a credential-less request does not notify the unauthorized listener", async () => {
    // The only way this happens is a read attempted before this browser has
    // ever minted or stored anything -- wiping a handle+credential pair that
    // was never sent would be wrong.
    const listener = vi.fn();
    onUnauthorized(listener);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "nope" }), { status: 401 })));
    await expect(apiFetch("/threads")).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });

  test("throws payload.detail on non-ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "nope" }), { status: 400 }),
    ));
    await expect(apiFetch("/threads")).rejects.toThrow("nope");
  });

  test("falls back to a status message when detail is an empty string", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "" }), { status: 500 }),
    ));
    await expect(apiFetch("/threads")).rejects.toThrow("Request failed: 500");
  });

  test("uses a structured detail's message and keeps the rest of the payload reachable", async () => {
    const detail = { message: "Thread is decided.", decision_message_id: "m_7" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail }), { status: 409 }),
    ));

    const error = await apiFetch("/threads/t1/messages").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    // Stringifying the object gives the user "[object Object]" and drops the id.
    expect((error as ApiError).message).toBe("Thread is decided.");
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).detail).toEqual(detail);
  });

  test("falls back to a status message when a structured detail has no message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: { decision_message_id: "m_7" } }), { status: 409 }),
    ));
    await expect(apiFetch("/threads")).rejects.toThrow("Request failed: 409");
  });
});
