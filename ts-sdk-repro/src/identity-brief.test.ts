import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildIdentityBrief } from "./identity-brief.js";
import { writeSlotBinding } from "./identity-file.js";

const API = "http://127.0.0.1:8060";

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "agent-collab-")), "identities.json");
}

function stubRoster(rows: unknown[]): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
}

describe("buildIdentityBrief", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("reports the slot default when the file remembers one", async () => {
    const path = tempFile();
    writeSlotBinding(path, API, "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡", has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault?.name).toBe("wren");
  });

  it("still offers the roster when the slot misses", async () => {
    const path = tempFile();
    writeSlotBinding(path, API, "other-slot", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡", has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault).toBeNull();
    expect(brief.roster.map((row) => row.name)).toContain("wren");
  });

  it("lists taken names from the server, not the file", async () => {
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: null, has_live_host: true },
      { handle: "agt_2222222222222222", display_name: "dex", avatar: null, has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a", currentHandle: null
    });

    expect(brief.taken.sort()).toEqual(["dex", "wren"]);
  });

  it("drops a remembered handle the server no longer knows", async () => {
    // The file is a cache and the server is authoritative, so a handle the
    // server has forgotten must not reach the agent as something adoptable.
    const path = tempFile();
    writeSlotBinding(path, API, "slot-a", {
      handle: "agt_dededededededede", name: "ghost", avatar: null, lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: null, has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault).toBeNull();
    expect(brief.roster).toEqual([]);
  });

  it("carries the name a handle currently has on the server, not the cached one", async () => {
    // Someone renamed while this file sat on disk. Routing is by handle, so the
    // brief must show the live label rather than the stale snapshot.
    const path = tempFile();
    writeSlotBinding(path, API, "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "mira", avatar: "🔍", has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault?.name).toBe("mira");
  });

  it("degrades to a usable brief when the server is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a", currentHandle: null
    });

    expect(brief.roster).toEqual([]);
    expect(brief.consequences).toContain("@mention handle");
  });

  it("marks a provisional identity as provisional", async () => {
    stubRoster([
      { handle: "agt_3333333333333333", display_name: "quiet-heron", avatar: null,
        provisional: true, has_live_host: true }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a",
      currentHandle: "agt_3333333333333333"
    });

    expect(brief.provisional).toBe(true);
  });

  it("does not call a chosen identity provisional", async () => {
    stubRoster([
      { handle: "agt_3333333333333333", display_name: "wren", avatar: null,
        provisional: false, has_live_host: true }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a",
      currentHandle: "agt_3333333333333333"
    });

    expect(brief.provisional).toBe(false);
    expect(brief.current?.name).toBe("wren");
  });
});
