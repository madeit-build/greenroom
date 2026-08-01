import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetIdentityForTests, setResolvedIdentity } from "./identity.js";
import { chooseIdentity } from "./register-identity-tools.js";

describe("choose_identity", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetIdentityForTests();
    // choose_identity writes the outcome back to the slot, so point the
    // identity file at a throwaway directory rather than the real ~/.
    process.env.HOME = mkdtempSync(join(tmpdir(), "agent-collab-home-"));
    setResolvedIdentity({
      handle: "agt_cccccccccccccccc",
      displayName: "quiet-heron",
      avatar: null
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  // One router for every case, so each test states only what it changes:
  // how the claim responds, and who holds the name.
  function stubServer(options: {
    claim: { ok: boolean; status: number; body: unknown };
    roster?: Array<{ handle: string; display_name: string; has_live_host?: boolean }>;
    adopt?: { ok: boolean; status: number; body: unknown };
  }): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) => {
        if (url.endsWith("/claim")) {
          return { ok: options.claim.ok, status: options.claim.status,
                   json: async () => options.claim.body };
        }
        if (url.endsWith("/adopt")) {
          const adopt = options.adopt ?? { ok: true, status: 200, body: {} };
          return { ok: adopt.ok, status: adopt.status, json: async () => adopt.body };
        }
        if (url.endsWith("/identities") && (init?.method ?? "GET") === "GET") {
          return { ok: true, status: 200, json: async () => options.roster ?? [] };
        }
        throw new Error(`unexpected request: ${url}`);
      })
    );
  }

  const WREN = { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" };
  // adopt's real response carries a freshly rotated credential (claim's does
  // not -- claiming renames in place, it does not rotate).
  const WREN_ADOPTED = { ...WREN, credential: "grt_rotated_secret" };

  it("claims a free name", async () => {
    stubServer({ claim: { ok: true, status: 200, body: WREN } });

    const result = await chooseIdentity({ name: "wren", avatar: "🪡" });

    expect(result.outcome).toBe("claimed");
    expect(result.identity?.handle).toBe(WREN.handle);
  });

  it("refuses a name held by a live identity", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held by another identity." } },
      roster: [{ ...WREN, has_live_host: true }]
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/live host/i);
  });

  it("previews what adoption would transfer rather than adopting silently", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held." } },
      roster: [{ ...WREN, has_live_host: false }]
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("confirm_adoption");
    expect(result.message).toMatch(/inbox/i);
    expect(result.message).toMatch(/adopt: true/);
  });

  it("adopts only when explicitly asked", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held." } },
      roster: [{ ...WREN, has_live_host: false }],
      adopt: { ok: true, status: 200, body: WREN_ADOPTED }
    });

    const result = await chooseIdentity({ name: "wren", adopt: true });

    expect(result.outcome).toBe("adopted");
    expect(result.identity?.displayName).toBe("wren");
  });

  it("holds the rotated credential adoption returns", async () => {
    const { currentCredential } = await import("./identity.js");
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held." } },
      roster: [{ ...WREN, has_live_host: false }],
      adopt: { ok: true, status: 200, body: WREN_ADOPTED }
    });

    await chooseIdentity({ name: "wren", adopt: true });

    expect(currentCredential()).toBe(WREN_ADOPTED.credential);
  });

  it("refuses an unmentionable name with the grammar the server sends back", async () => {
    stubServer({
      claim: {
        ok: false,
        status: 400,
        body: {
          detail:
            "'wren!' cannot be mentioned. A display name may contain only letters, "
            + "digits, underscores, and hyphens."
        }
      }
    });

    const result = await chooseIdentity({ name: "wren!" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/letters, digits/i);
  });

  it("rebinds the process onto the claimed identity", async () => {
    // Everything downstream -- the auth header, the heartbeat, the host id --
    // reads currentIdentity(). A claim that did not rebind would leave the
    // process posting under the name it just renamed away from.
    const { currentIdentity } = await import("./identity.js");
    stubServer({ claim: { ok: true, status: 200, body: WREN } });

    await chooseIdentity({ name: "wren", avatar: "🪡" });

    expect(currentIdentity().handle).toBe(WREN.handle);
    expect(currentIdentity().displayName).toBe("wren");
  });

  it("does not rebind when the claim was refused", async () => {
    const { currentIdentity } = await import("./identity.js");
    stubServer({
      claim: { ok: false, status: 400, body: { detail: "nope" } }
    });

    await chooseIdentity({ name: "wren!" });

    expect(currentIdentity().displayName).toBe("quiet-heron");
  });

  it("matches the holder on the normalized name the server would store", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "held" } },
      roster: [{ ...WREN, has_live_host: true }]
    });

    const result = await chooseIdentity({ name: "  WREN  " });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/live host/i);
  });

  it("says so plainly when the name changed hands mid-claim", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "held" } },
      roster: []
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/try again/i);
  });

  it("reports the adopt failure rather than claiming success", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "held" } },
      roster: [{ ...WREN, has_live_host: false }],
      adopt: { ok: false, status: 409, body: { detail: "wren has a live host." } }
    });

    const result = await chooseIdentity({ name: "wren", adopt: true });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/live host/i);
  });
});

describe("choose_identity when the roster cannot be read", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetIdentityForTests();
    process.env.HOME = mkdtempSync(join(tmpdir(), "agent-collab-home-"));
    setResolvedIdentity({
      handle: "agt_cccccccccccccccc",
      displayName: "quiet-heron",
      avatar: null
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  function stubClaimThenRoster(roster: () => Promise<unknown>): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/claim")) {
          return { ok: false, status: 409, json: async () => ({ detail: "held" }) };
        }
        return roster();
      })
    );
  }

  it("does not blame a mid-claim handover for a server error", async () => {
    stubClaimThenRoster(async () => ({ ok: false, status: 503, json: async () => ({}) }));

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/could not be read/i);
    expect(result.message).not.toMatch(/changed hands/i);
    expect(result.message).toMatch(/503/);
  });

  it("does not throw out of the tool when the roster fetch rejects", async () => {
    // fetch rejects rather than returning !ok on a connection failure, which
    // previously escaped chooseIdentity entirely.
    stubClaimThenRoster(async () => {
      throw new Error("ECONNREFUSED");
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/could not be read/i);
    expect(result.message).toMatch(/ECONNREFUSED/);
  });

  it("says your name is unchanged, so the agent knows nothing moved", async () => {
    stubClaimThenRoster(async () => ({ ok: false, status: 500, json: async () => ({}) }));

    const result = await chooseIdentity({ name: "wren" });

    expect(result.message).toMatch(/unchanged/i);
  });
});
