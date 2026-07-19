import { describe, expect, test, vi, beforeEach } from "vitest";
import { apiFetch } from "./client";

describe("apiFetch", () => {
  beforeEach(() => vi.restoreAllMocks());

  test("sends identity headers and parses JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await apiFetch<{ ok: boolean }>("/threads", { identity: { name: "wren", token: "t" } });
    expect(result).toEqual({ ok: true });
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get("X-Agent-Name")).toBe("wren");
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
});
