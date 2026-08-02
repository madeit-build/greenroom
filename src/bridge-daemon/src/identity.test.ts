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

function stubFetchCapturingRequest(
  handler: () => Promise<{ ok: boolean; json: () => unknown }>,
): { calls: Array<{ url: string; headers: Record<string, string> }> } {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return handler();
  }) as unknown as typeof fetch;
  return { calls };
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

// Regression guard: the daemon makes no authenticated calls by default and
// depends on nothing but the websocket feed to run. warmRosterCache() must
// swallow a down/unreachable (or, on a closed-reads instance with no
// identity configured, unauthorized) HTTP API rather than let it propagate,
// or startup would become fatal on exactly the dependency this daemon is
// supposed to be able to run without.
test("warmRosterCache does not throw when the HTTP API is unreachable, so startup can continue", async () => {
  globalThis.fetch = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;

  await assert.doesNotReject(() => warmRosterCache("http://127.0.0.1:8060"));

  // Roster stays empty and resolution degrades to the placeholder instead of
  // the daemon crashing or ever surfacing a raw handle.
  assert.equal(resolveDisplayName("agt_4444444444444444"), UNRESOLVED_DISPLAY_NAME);
});

// A configured bridge identity (AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE/_TOKEN)
// must prove itself on the roster fetch the same as any other caller, now
// that GET /identities closes behind proof by default. Without this, a
// bridge pointed at a closed-reads instance would 401 even when it was
// handed valid credentials, because the headers would never leave this file.
test("refreshRoster sends X-Identity-Handle/X-Identity-Token when a bridge identity is configured", async () => {
  const { calls } = stubFetchCapturingRequest(async () => ({
    ok: true,
    json: () => [],
  }));

  await refreshRoster("http://127.0.0.1:8060", "agt_bridge0000000000", "grt_bridgesecret");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:8060/identities");
  assert.deepEqual(calls[0].headers, {
    "X-Identity-Handle": "agt_bridge0000000000",
    "X-Identity-Token": "grt_bridgesecret",
  });
});

// The unconfigured case (existing behaviour, exercised elsewhere in this
// file) must keep sending no auth headers at all -- only works against an
// ANON_READ instance, and that's the point: presenting no identity must not
// silently become presenting empty-string headers.
test("refreshRoster sends no identity headers when unconfigured", async () => {
  const { calls } = stubFetchCapturingRequest(async () => ({
    ok: true,
    json: () => [],
  }));

  await refreshRoster("http://127.0.0.1:8060");

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].headers, {});
});
