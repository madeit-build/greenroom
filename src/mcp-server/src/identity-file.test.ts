import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clearSlotBinding,
  readCredential,
  readIdentityFile,
  writeCredential,
  writeSlotBinding
} from "./identity-file.js";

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

  it("a credential round-trips per server and per handle", () => {
    const path = tempFile();
    writeCredential(path, "http://a:8060", "agt_1", "grt_secret_a");
    writeCredential(path, "http://b:8060", "agt_1", "grt_secret_b");
    expect(readCredential(path, "http://a:8060", "agt_1")).toBe("grt_secret_a");
    expect(readCredential(path, "http://b:8060", "agt_1")).toBe("grt_secret_b");
    expect(readCredential(path, "http://a:8060", "agt_other")).toBeNull();
  });

  it("reads no credential for a file predating the credentials map", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: null, lastSeenSlot: null
    });
    expect(readCredential(path, "http://a", "agt_1111111111111111")).toBeNull();
  });

  it("reads no credential when the file does not exist", () => {
    expect(readCredential(tempFile(), "http://a", "agt_1111111111111111")).toBeNull();
  });

  it("survives writing a credential to a corrupt file instead of throwing", () => {
    const path = tempFile();
    writeFileSync(path, "{ this is not json");
    expect(() => writeCredential(path, "http://a", "agt_1", "grt_x")).not.toThrow();
    expect(readCredential(path, "http://a", "agt_1")).toBe("grt_x");
  });

  it("clearSlotBinding removes both the slot and its credential", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: null, lastSeenSlot: null
    });
    writeCredential(path, "http://a", "agt_1111111111111111", "grt_dead");

    clearSlotBinding(path, "http://a", "slot-a");

    const result = readIdentityFile(path, "http://a");
    expect(result.slots["slot-a"]).toBeUndefined();
    expect(readCredential(path, "http://a", "agt_1111111111111111")).toBeNull();
  });

  it("clearSlotBinding on an empty file does not throw", () => {
    expect(() => clearSlotBinding(tempFile(), "http://a", "slot-a")).not.toThrow();
  });
});
