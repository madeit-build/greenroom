import { describe, expect, test, vi, beforeEach } from "vitest";
import { ApiError, apiFetch } from "./client";

describe("apiFetch", () => {
  beforeEach(() => vi.restoreAllMocks());

  test("sends identity headers and parses JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await apiFetch<{ ok: boolean }>("/threads", {
      identity: { handle: "agt_1111111111111111", token: "t" },
    });
    expect(result).toEqual({ ok: true });
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get("X-Identity-Handle")).toBe("agt_1111111111111111");
    expect(headers.get("X-Agent-Token")).toBe("t");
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
