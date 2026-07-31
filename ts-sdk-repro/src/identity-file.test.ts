import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readIdentityFile, writeSlotBinding } from "./identity-file.js";

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "agent-collab-")), "identities.json");
}

describe("the identity file", () => {
  it("reads an empty result when the file does not exist", () => {
    const result = readIdentityFile(tempFile(), "http://127.0.0.1:8060");
    expect(result.slots).toEqual({});
    expect(result.roster).toEqual([]);
  });

  it("survives a corrupt file instead of throwing", () => {
    const path = tempFile();
    writeFileSync(path, "{ this is not json");
    const result = readIdentityFile(path, "http://127.0.0.1:8060");
    expect(result.slots).toEqual({});
  });

  it("round-trips a slot binding", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://127.0.0.1:8060", "slot-a", {
      handle: "agt_1111111111111111",
      name: "wren",
      avatar: "🪡",
      lastSeenSlot: "/code/agent-collab · claude-code"
    });
    const result = readIdentityFile(path, "http://127.0.0.1:8060");
    expect(result.slots["slot-a"]).toBe("agt_1111111111111111");
    expect(result.roster[0].name).toBe("wren");
  });

  it("keeps servers apart", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_aaaaaaaaaaaaaaaa", name: "wren", avatar: null, lastSeenSlot: null
    });
    writeSlotBinding(path, "http://b", "slot-a", {
      handle: "agt_bbbbbbbbbbbbbbbb", name: "wren", avatar: null, lastSeenSlot: null
    });
    expect(readIdentityFile(path, "http://a").slots["slot-a"]).toBe("agt_aaaaaaaaaaaaaaaa");
    expect(readIdentityFile(path, "http://b").slots["slot-a"]).toBe("agt_bbbbbbbbbbbbbbbb");
  });

  it("replaces an existing binding for the same slot rather than duplicating", () => {
    const path = tempFile();
    const base = { name: "wren", avatar: null, lastSeenSlot: null };
    writeSlotBinding(path, "http://a", "slot-a", { ...base, handle: "agt_1111111111111111" });
    writeSlotBinding(path, "http://a", "slot-a", { ...base, handle: "agt_2222222222222222" });
    const result = readIdentityFile(path, "http://a");
    expect(result.slots["slot-a"]).toBe("agt_2222222222222222");
    expect(result.roster).toHaveLength(1);
  });

  it("writes json a human can edit", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    expect(readFileSync(path, "utf8")).toContain("\n  ");
  });
});
