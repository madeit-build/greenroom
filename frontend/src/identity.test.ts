import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDENTITY_HANDLE_KEY, resolveIdentityHandle } from "./identity";

const API = "http://127.0.0.1:8060";

function rosterOf(rows: Array<{ handle: string; display_name: string; avatar: string | null }>) {
  return { ok: true, json: async () => rows };
}

describe("resolveIdentityHandle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("keeps a stored handle the server still knows", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    const fetchMock = vi.fn().mockResolvedValue(
      rosterOf([{ handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" }])
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(await resolveIdentityHandle(API, "wren", "🪡")).toBe("agt_1111111111111111");
    // Verified, not re-minted: one roster read and nothing else.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-resolves a stored handle the server has never heard of", async () => {
    // The state every tab left open across the identity migration is in. Every
    // write route 404s this handle, so trusting it forever would leave the tab
    // unable to post with no way back.
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_deadbeefdeadbeef");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      rosterOf([{ handle: "agt_2222222222222222", display_name: "wren", avatar: "🪡" }])
    ));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_2222222222222222");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_2222222222222222");
  });

  it("mints a replacement when the stale handle's name is free too", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_deadbeefdeadbeef");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(rosterOf([]))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ handle: "agt_3333333333333333", display_name: "wren", avatar: "🪡" })
      }));

    expect(await resolveIdentityHandle(API, "wren", "🪡")).toBe("agt_3333333333333333");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_3333333333333333");
  });

  it("reuses an identity that already holds the name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      rosterOf([{ handle: "agt_2222222222222222", display_name: "wren", avatar: "🪡" }])
    ));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_2222222222222222");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_2222222222222222");
  });

  it("mints one when the name is free", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(rosterOf([]))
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

  it("leaves a stored handle in place when the roster cannot be read", async () => {
    // An unreachable server is not evidence that the handle is gone.
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    expect(await resolveIdentityHandle(API, "wren", "🪡")).toBeNull();
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_1111111111111111");
  });
});
