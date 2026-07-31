import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentIdentity, resetIdentityForTests, resolveIdentity } from "./identity.js";

describe("resolveIdentity", () => {
  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  it("reuses an identity that already holds the configured name", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" }
      ]
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentity("wren", "🪡");

    expect(identity.handle).toBe("agt_1111111111111111");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mints one when the name is not yet held", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          handle: "agt_2222222222222222",
          display_name: "wren",
          avatar: "🪡"
        })
      });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentity("wren", "🪡");

    expect(identity.handle).toBe("agt_2222222222222222");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws if the identity is read before it is resolved", () => {
    expect(() => currentIdentity()).toThrow(/not resolved/i);
  });
});
