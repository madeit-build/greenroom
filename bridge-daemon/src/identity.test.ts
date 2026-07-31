import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  UNRESOLVED_DISPLAY_NAME,
  refreshRoster,
  resetRosterForTests,
  resolveDisplayName,
  warmRosterCache,
} from "./identity.js";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetRosterForTests();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(handler: () => Promise<{ ok: boolean; json: () => unknown }>): void {
  globalThis.fetch = (async () => handler()) as unknown as typeof fetch;
}

test("resolveDisplayName falls back to a placeholder, never the raw handle", () => {
  assert.equal(resolveDisplayName("agt_deadbeefdeadbeef"), UNRESOLVED_DISPLAY_NAME);
});

test("refreshRoster populates resolveDisplayName for other agents' handles", async () => {
  stubFetch(async () => ({
    ok: true,
    json: () => [{ handle: "agt_3333333333333333", display_name: "wren", avatar: null }],
  }));

  await refreshRoster("http://127.0.0.1:8060");

  assert.equal(resolveDisplayName("agt_3333333333333333"), "wren");
});

// Regression guard: the daemon makes no authenticated calls and depends on
// nothing but the websocket feed to run. warmRosterCache() must swallow a
// down/unreachable HTTP API rather than let it propagate, or startup would
// become fatal on exactly the dependency this daemon is supposed to be able
// to run without.
test("warmRosterCache does not throw when the HTTP API is unreachable, so startup can continue", async () => {
  globalThis.fetch = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;

  await assert.doesNotReject(() => warmRosterCache("http://127.0.0.1:8060"));

  // Roster stays empty and resolution degrades to the placeholder instead of
  // the daemon crashing or ever surfacing a raw handle.
  assert.equal(resolveDisplayName("agt_4444444444444444"), UNRESOLVED_DISPLAY_NAME);
});
