import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, authHeaders } from "./api.js";
import { currentCredential, resetIdentityForTests, resolveIdentityForSlot } from "./identity.js";

const API = "http://127.0.0.1:8060";

// apiFetch reads and writes identity state, and resolveIdentityForSlot reads
// and writes ~/.agent-collab/identities.json, so every case gets a throwaway
// home and a reset identity module rather than touching real state.
function isolatedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "agent-collab-home-"));
  process.env.HOME = home;
  return home;
}

function seedIdentityFile(
  home: string,
  handle: string,
  credential: string | null
): void {
  const dir = join(home, ".agent-collab");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "identities.json"),
    JSON.stringify(
      {
        [API]: {
          slots: { "slot-a": handle },
          roster: [{ handle, name: "wren", avatar: null, lastSeenSlot: null }],
          credentials: credential === null ? undefined : { [handle]: credential }
        }
      },
      null,
      2
    )
  );
}

function fakeResponse(options: {
  ok: boolean;
  status: number;
  statusText?: string;
  issuedHeader?: string;
  body?: unknown;
}): Response {
  return {
    ok: options.ok,
    status: options.status,
    statusText: options.statusText ?? "",
    headers: {
      get: (name: string) => (name === "X-Identity-Credential-Issued" ? options.issuedHeader ?? null : null)
    },
    json: async () => options.body ?? {},
    text: async () => JSON.stringify(options.body ?? {})
  } as unknown as Response;
}

const HANDLE = "agt_1111111111111111";

describe("apiFetch", () => {
  const ORIGINAL_HOME = process.env.HOME;

  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.HOME = ORIGINAL_HOME;
  });

  it("invalidates a held credential when an authenticated request comes back 401", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, "grt_dead_secret");
    // The resolution itself makes no network call (see identity.test.ts) --
    // stub fetch only for the apiFetch call under test.
    await resolveIdentityForSlot("slot-a");
    expect(currentCredential()).toBe("grt_dead_secret");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(fakeResponse({ ok: false, status: 401, statusText: "Unauthorized" }))
    );

    await expect(
      apiFetch("/presence/heartbeat", { method: "POST", headers: authHeaders() })
    ).rejects.toThrow(/401/);

    expect(currentCredential()).toBeNull();
    const { readIdentityFile, readCredential, defaultIdentityFilePath } = await import("./identity-file.js");
    const file = readIdentityFile(defaultIdentityFilePath(), API);
    expect(file.slots["slot-a"]).toBeUndefined();
    expect(readCredential(defaultIdentityFilePath(), API, HANDLE)).toBeNull();
  });

  it("does not invalidate anything on a 401 to a request that carried no credential", async () => {
    // A credential-less 401 (e.g. a legacy identity's first authenticated
    // call, handle known but no token yet) is an expected outcome, not proof
    // that a held credential is dead -- there is nothing to invalidate.
    isolatedHome();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(fakeResponse({ ok: false, status: 401, statusText: "Unauthorized" }))
    );

    await expect(apiFetch("/presence/heartbeat", { method: "POST" })).rejects.toThrow(/401/);

    expect(currentCredential()).toBeNull();
  });

  it("does not invalidate a held credential when THIS call sent no token, even though one is held", async () => {
    // The exact corruption vector the gate must not reopen: a credential is
    // held (currentCredential() !== null), but the specific call that 401'd
    // never carried it -- e.g. a call site that forgot authHeaders(), which
    // is precisely how helpers.ts:34 broke before this was hardened. Gating
    // on "was a token held" rather than "did this call send one" would wipe
    // a credential that is still perfectly valid.
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, "grt_still_valid_secret");
    await resolveIdentityForSlot("slot-a");
    expect(currentCredential()).toBe("grt_still_valid_secret");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(fakeResponse({ ok: false, status: 401, statusText: "Unauthorized" }))
    );

    // No headers at all -- in particular, no X-Identity-Token -- even though
    // currentCredential() is non-null at the moment this call is made.
    await expect(apiFetch("/threads/some-thread")).rejects.toThrow(/401/);

    expect(currentCredential()).toBe("grt_still_valid_secret");
    const { readIdentityFile, readCredential, defaultIdentityFilePath } = await import("./identity-file.js");
    const file = readIdentityFile(defaultIdentityFilePath(), API);
    expect(file.slots["slot-a"]).toBe(HANDLE);
    expect(readCredential(defaultIdentityFilePath(), API, HANDLE)).toBe("grt_still_valid_secret");
  });

  it("invalidates when the call explicitly sent the token and got 401", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, "grt_dead_secret");
    await resolveIdentityForSlot("slot-a");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(fakeResponse({ ok: false, status: 401, statusText: "Unauthorized" }))
    );

    await expect(
      apiFetch("/threads/some-thread", { headers: { "X-Identity-Token": "grt_dead_secret" } })
    ).rejects.toThrow(/401/);

    expect(currentCredential()).toBeNull();
  });

  it("captures the one-time issue header and persists it", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, null);
    await resolveIdentityForSlot("slot-a");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        fakeResponse({ ok: true, status: 200, issuedHeader: "grt_issued_on_first_use", body: {} })
      )
    );

    await apiFetch("/presence/heartbeat", { method: "POST", headers: authHeaders() });

    expect(currentCredential()).toBe("grt_issued_on_first_use");
    const { readCredential, defaultIdentityFilePath } = await import("./identity-file.js");
    expect(readCredential(defaultIdentityFilePath(), API, HANDLE)).toBe("grt_issued_on_first_use");
  });

  it("captures the issue header even on a failing response", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, null);
    await resolveIdentityForSlot("slot-a");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        fakeResponse({
          ok: false,
          status: 500,
          statusText: "Internal Server Error",
          issuedHeader: "grt_issued_then_failed"
        })
      )
    );

    await expect(apiFetch("/presence/heartbeat", { method: "POST" })).rejects.toThrow(/500/);

    expect(currentCredential()).toBe("grt_issued_then_failed");
  });
});

describe("authHeaders", () => {
  const ORIGINAL_HOME = process.env.HOME;

  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.HOME = ORIGINAL_HOME;
  });

  it("stamps X-Identity-Token when a credential is held", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, "grt_held_secret");
    vi.stubGlobal("fetch", vi.fn());
    await resolveIdentityForSlot("slot-a");

    const headers = authHeaders() as Record<string, string>;

    expect(headers["X-Identity-Token"]).toBe("grt_held_secret");
    expect(headers["X-Identity-Handle"]).toBe(HANDLE);
  });

  it("omits X-Identity-Token when no credential is held", async () => {
    const home = isolatedHome();
    seedIdentityFile(home, HANDLE, null);
    vi.stubGlobal("fetch", vi.fn());
    await resolveIdentityForSlot("slot-a");

    const headers = authHeaders() as Record<string, string>;

    expect(headers).not.toHaveProperty("X-Identity-Token");
  });
});
