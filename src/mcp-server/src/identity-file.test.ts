import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

  it("refuses to write a credential over a corrupt file, without throwing", () => {
    const path = tempFile();
    writeFileSync(path, "{ this is not json");
    const before = readFileSync(path, "utf8");

    // Not throwing is the promise this test has always made, and it still
    // holds. What changed is the second assertion: it used to require the
    // write to SUCCEED, which meant requiring the corrupt file to be
    // overwritten -- and that file may hold other instances' bearer
    // credentials. Refusing the write is the correct degradation.
    expect(() => writeCredential(path, "http://a", "agt_1", "grt_x")).not.toThrow();
    expect(readCredential(path, "http://a", "agt_1")).toBeNull();
    expect(readFileSync(path, "utf8")).toBe(before);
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

  // Permissions: this file now holds bearer credentials, so it needs
  // ~/.ssh-grade protection, not the 0644 a public roster cache was fine
  // with. POSIX-only -- chmod is largely a no-op on Windows.
  (process.platform === "win32" ? it.skip : it)(
    "a credential write leaves the file at mode 0600",
    () => {
      const path = tempFile();
      writeCredential(path, "http://a", "agt_1", "grt_secret");
      const mode = statSync(path).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  );

  (process.platform === "win32" ? it.skip : it)(
    "tightens a pre-existing 0644 file the first time a credential is written",
    () => {
      // Every install predating this file's credentials map has a
      // world-readable identities.json. writeFileSync's `mode` option only
      // applies when a file is newly created, so the tighten has to be
      // active, not just "write new files correctly."
      const path = tempFile();
      writeFileSync(path, "{}", "utf8");
      chmodSync(path, 0o644);
      expect(statSync(path).mode & 0o777).toBe(0o644);

      writeCredential(path, "http://a", "agt_1", "grt_secret");

      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  );
});

// --- Regression: an unreadable identity file must never be overwritten ---
//
// readAll() used to swallow every failure into {}, so any writer that ran
// against a corrupt or briefly unreadable file rewrote it containing only the
// server it was touching -- silently destroying every other server's slots,
// roster and credentials, including live agent bearer secrets.

describe("an unreadable identity file is never overwritten", () => {
  const API_BASE_URL = "http://127.0.0.1:8060";
  const OTHER = "http://other-instance:9999";

  function corruptFileWith(contents: string): string {
    const path = join(mkdtempSync(join(tmpdir(), "identity-corrupt-")), "identities.json");
    writeFileSync(path, contents, "utf8");
    return path;
  }

  it("writeCredential leaves a corrupt file byte-for-byte intact", () => {
    const path = corruptFileWith("{ this is not json");
    const before = readFileSync(path, "utf8");
    writeCredential(path, API_BASE_URL, "h-1", "grt_secret");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("writeSlotBinding leaves a corrupt file byte-for-byte intact", () => {
    const path = corruptFileWith("{ this is not json");
    const before = readFileSync(path, "utf8");
    writeSlotBinding(path, API_BASE_URL, "/w", { handle: "h-1", name: "one", avatar: null, lastSeenSlot: null });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("clearSlotBinding leaves a corrupt file byte-for-byte intact", () => {
    const path = corruptFileWith("{ this is not json");
    const before = readFileSync(path, "utf8");
    clearSlotBinding(path, API_BASE_URL, "/w");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("a top-level JSON array is treated as corrupt, not as an empty object", () => {
    const path = corruptFileWith('["not", "a", "map"]');
    const before = readFileSync(path, "utf8");
    writeCredential(path, API_BASE_URL, "h-1", "grt_secret");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("never destroys another server's credentials when this server's write runs", () => {
    const path = join(mkdtempSync(join(tmpdir(), "identity-multi-")), "identities.json");
    writeCredential(path, OTHER, "h-other", "grt_other_secret");
    writeCredential(path, API_BASE_URL, "h-mine", "grt_my_secret");
    expect(readCredential(path, OTHER, "h-other")).toBe("grt_other_secret");
    expect(readCredential(path, API_BASE_URL, "h-mine")).toBe("grt_my_secret");
  });

  it("readers still degrade to empty rather than throwing on a corrupt file", () => {
    const path = corruptFileWith("{ this is not json");
    expect(() => readIdentityFile(path, API_BASE_URL)).not.toThrow();
    expect(readIdentityFile(path, API_BASE_URL)).toEqual({ slots: {}, roster: [] });
    expect(readCredential(path, API_BASE_URL, "h-1")).toBeNull();
  });

  it("a missing file is still treated as empty and is still writable", () => {
    const path = join(mkdtempSync(join(tmpdir(), "identity-absent-")), "identities.json");
    writeCredential(path, API_BASE_URL, "h-1", "grt_secret");
    expect(readCredential(path, API_BASE_URL, "h-1")).toBe("grt_secret");
  });
});
