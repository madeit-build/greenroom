import { beforeEach, describe, expect, test } from "vitest";
import {
  IDENTITY_CREDENTIAL_KEY,
  IDENTITY_HANDLE_KEY,
  clearStoredIdentity,
  readStoredIdentity,
  storeCredential,
  storeIdentity,
} from "./identity";

// resolveIdentityHandle (GET /identities to verify a stored handle) is gone:
// that read now closes behind proof the same as every other GET, so it
// cannot verify a handle this browser doesn't have proof for yet. What
// replaces it is optimistic, cache-only resolution -- no network round trip
// at all, mirroring the mcp-server adapter's resolveIdentityForSlot.

describe("readStoredIdentity", () => {
  beforeEach(() => window.localStorage.clear());

  test("returns null when neither key is stored", () => {
    expect(readStoredIdentity()).toBeNull();
  });

  test("returns the handle with a null credential when only the handle is stored (the upgrade case)", () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");

    expect(readStoredIdentity()).toEqual({ handle: "agt_1111111111111111", credential: null });
  });

  test("returns both when both are stored", () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_abc");

    expect(readStoredIdentity()).toEqual({ handle: "agt_1111111111111111", credential: "grt_abc" });
  });

  test("never makes a network request", () => {
    let called = false;
    const originalFetch = window.fetch;
    window.fetch = (() => {
      called = true;
      throw new Error("readStoredIdentity must not fetch");
    }) as typeof window.fetch;
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");

    try {
      const result = readStoredIdentity();
      expect(result).toEqual({ handle: "agt_1111111111111111", credential: null });
      expect(called).toBe(false);
    } finally {
      window.fetch = originalFetch;
    }
  });
});

describe("storeIdentity", () => {
  beforeEach(() => window.localStorage.clear());

  test("writes both keys", () => {
    storeIdentity({ handle: "agt_1111111111111111", credential: "grt_abc" });

    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_1111111111111111");
    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBe("grt_abc");
  });

  test("clears any stale credential when storing an identity minted without one", () => {
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_stale");

    storeIdentity({ handle: "agt_2222222222222222", credential: null });

    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBeNull();
  });
});

describe("storeCredential", () => {
  beforeEach(() => window.localStorage.clear());

  test("persists just the credential, leaving a previously-stored handle alone", () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");

    storeCredential("grt_issued");

    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_1111111111111111");
    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBe("grt_issued");
  });
});

describe("clearStoredIdentity", () => {
  test("removes both keys", () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_abc");

    clearStoredIdentity();

    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBeNull();
    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBeNull();
  });
});
