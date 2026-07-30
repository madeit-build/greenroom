import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDENTITY_HANDLE_KEY, resolveIdentityHandle } from "./identity";

const API = "http://127.0.0.1:8060";

describe("resolveIdentityHandle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("returns a stored handle without touching the network", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_1111111111111111");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses an identity that already holds the name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ handle: "agt_2222222222222222", display_name: "wren", avatar: "🪡" }]
    }));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_2222222222222222");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_2222222222222222");
  });

  it("mints one when the name is free", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ handle: "agt_3333333333333333", display_name: "wren", avatar: "🪡" })
      }));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_3333333333333333");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_3333333333333333");
  });

  it("returns null rather than throwing when the server is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    expect(await resolveIdentityHandle(API, "wren", "🪡")).toBeNull();
  });
});
