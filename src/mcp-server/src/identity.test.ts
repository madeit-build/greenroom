import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  currentCredential,
  currentIdentity,
  invalidateCredential,
  resetIdentityForTests,
  resolveIdentityForSlot
} from "./identity.js";
import type { StoredIdentity } from "./identity-file.js";

const API = "http://127.0.0.1:8060";

// resolveIdentityForSlot reads and writes ~/.agent-collab/identities.json, so
// every case gets a throwaway home rather than touching the real one.
function isolatedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "agent-collab-home-"));
  process.env.HOME = home;
  return home;
}

function seedIdentityFile(
  home: string,
  entry: {
    slots?: Record<string, string>;
    roster?: StoredIdentity[];
    credentials?: Record<string, string>;
  }
): void {
  const dir = join(home, ".agent-collab");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "identities.json"),
    JSON.stringify(
      {
        [API]: {
          slots: entry.slots ?? {},
          roster: entry.roster ?? [],
          credentials: entry.credentials
        }
      },
      null,
      2
    )
  );
}

const WREN_ROW: StoredIdentity = {
  handle: "agt_1111111111111111",
  name: "wren",
  avatar: "🪡",
  lastSeenSlot: null
};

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

  it("reuses the identity the slot remembers, without a network call", async () => {
    // Reads are closed by default now, so an anonymous verify read against
    // /identities would just 401. Resolution must not attempt one: a
    // remembered slot with a cached roster row resolves entirely from disk.
    const home = isolatedHome();
    seedIdentityFile(home, { slots: { "slot-a": WREN_ROW.handle }, roster: [WREN_ROW] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-a");

    expect(identity.handle).toBe(WREN_ROW.handle);
    expect(identity.displayName).toBe("wren");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resumes a stored credential from the file without proving it upfront", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, {
      slots: { "slot-a": WREN_ROW.handle },
      roster: [WREN_ROW],
      credentials: { [WREN_ROW.handle]: "grt_stored_secret" }
    });
    vi.stubGlobal("fetch", vi.fn());

    await resolveIdentityForSlot("slot-a");

    expect(currentCredential()).toBe("grt_stored_secret");
  });

  it("resolves with no credential held when the slot's identity is legacy (pre-credential)", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, { slots: { "slot-a": WREN_ROW.handle }, roster: [WREN_ROW] });
    vi.stubGlobal("fetch", vi.fn());

    await resolveIdentityForSlot("slot-a");

    expect(currentCredential()).toBeNull();
  });

  it("mints a provisional identity when the slot is new", async () => {
    isolatedHome();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        handle: "agt_2222222222222222",
        display_name: "quiet-heron",
        avatar: null,
        credential: "grt_fresh_secret"
      })
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-new");

    expect(identity.handle).toBe("agt_2222222222222222");
    expect(identity.displayName).toBe("quiet-heron");
    expect(currentCredential()).toBe("grt_fresh_secret");
    // The mint POST itself must go out credential-less: nothing existed yet
    // for this process to hold a token for.
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).not.toHaveProperty("X-Identity-Token");
  });

  it("mints fresh when the remembered handle has no cached roster row", async () => {
    // The file is a cache. A slot binding whose roster row is missing (stale
    // or hand-edited file) means there is nothing local to resolve
    // optimistically from -- not that a network verify is warranted.
    const home = isolatedHome();
    seedIdentityFile(home, { slots: { "slot-a": "agt_dededededededede" } });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        handle: "agt_3333333333333333",
        display_name: "slate-vireo",
        avatar: null,
        credential: "grt_another_secret"
      })
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentityForSlot("slot-a");

    expect(identity.handle).toBe("agt_3333333333333333");
    // One call: the mint. No verify read precedes it.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("remembers a freshly minted identity and its credential against the slot", async () => {
    const home = isolatedHome();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          handle: "agt_4444444444444444",
          display_name: "amber-otter",
          avatar: null,
          credential: "grt_remembered_secret"
        })
      })
    );

    await resolveIdentityForSlot("slot-remember");

    const { readCredential, readIdentityFile, defaultIdentityFilePath } = await import("./identity-file.js");
    const file = readIdentityFile(defaultIdentityFilePath(), API);
    expect(file.slots["slot-remember"]).toBe("agt_4444444444444444");
    expect(readCredential(defaultIdentityFilePath(), API, "agt_4444444444444444")).toBe(
      "grt_remembered_secret"
    );
  });

  it("throws if the identity is read before it is resolved", () => {
    expect(() => currentIdentity()).toThrow(/not resolved/i);
  });
});

describe("invalidateCredential", () => {
  const ORIGINAL_HOME = process.env.HOME;

  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.HOME = ORIGINAL_HOME;
  });

  it("clears the in-memory credential and this slot's file binding", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, {
      slots: { "slot-a": WREN_ROW.handle },
      roster: [WREN_ROW],
      credentials: { [WREN_ROW.handle]: "grt_dead_secret" }
    });
    vi.stubGlobal("fetch", vi.fn());
    await resolveIdentityForSlot("slot-a");
    expect(currentCredential()).toBe("grt_dead_secret");

    invalidateCredential();

    expect(currentCredential()).toBeNull();
    const { readIdentityFile, readCredential, defaultIdentityFilePath } = await import("./identity-file.js");
    const file = readIdentityFile(defaultIdentityFilePath(), API);
    expect(file.slots["slot-a"]).toBeUndefined();
    expect(readCredential(defaultIdentityFilePath(), API, WREN_ROW.handle)).toBeNull();
  });

  it("does not throw when no slot is bound yet", () => {
    isolatedHome();
    expect(() => invalidateCredential()).not.toThrow();
  });
});
