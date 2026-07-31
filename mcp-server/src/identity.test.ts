import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentIdentity, resetIdentityForTests, resolveIdentityForSlot } from "./identity.js";

const API = "http://127.0.0.1:8060";

// resolveIdentityForSlot reads and writes ~/.agent-collab/identities.json, so
// every case gets a throwaway home rather than touching the real one.
function isolatedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "agent-collab-home-"));
  process.env.HOME = home;
  return home;
}

function seedIdentityFile(home: string, slots: Record<string, string>): void {
  const dir = join(home, ".agent-collab");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "identities.json"),
    JSON.stringify({ [API]: { slots, roster: [] } }, null, 2)
  );
}

describe("resolveIdentityForSlot", () => {
  const ORIGINAL_HOME = process.env.HOME;

  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.HOME = ORIGINAL_HOME;
  });

  it("reuses the identity the slot remembers", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, { "slot-a": "agt_1111111111111111" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" }
      ]
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-a");

    expect(identity.handle).toBe("agt_1111111111111111");
    expect(identity.displayName).toBe("wren");
    // Roster read only -- no mint.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mints a provisional identity when the slot is new", async () => {
    isolatedHome();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        handle: "agt_2222222222222222",
        display_name: "quiet-heron",
        avatar: null
      })
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-new");

    expect(identity.handle).toBe("agt_2222222222222222");
    expect(identity.displayName).toBe("quiet-heron");
  });

  it("mints fresh when the remembered handle is unknown to this server", async () => {
    // The file is a cache. A handle the server has forgotten means the file is
    // stale, not that startup should fail.
    const home = isolatedHome();
    seedIdentityFile(home, { "slot-a": "agt_dededededededede" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          handle: "agt_3333333333333333",
          display_name: "slate-vireo",
          avatar: null
        })
      });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-a");

    expect(identity.handle).toBe("agt_3333333333333333");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("remembers a freshly minted identity against the slot", async () => {
    const home = isolatedHome();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          handle: "agt_4444444444444444",
          display_name: "amber-otter",
          avatar: null
        })
      })
    );

    await resolveIdentityForSlot("slot-remember");

    const { readIdentityFile, defaultIdentityFilePath } = await import("./identity-file.js");
    const file = readIdentityFile(defaultIdentityFilePath(), API);
    expect(file.slots["slot-remember"]).toBe("agt_4444444444444444");
  });

  it("throws if the identity is read before it is resolved", () => {
    expect(() => currentIdentity()).toThrow(/not resolved/i);
  });
});
