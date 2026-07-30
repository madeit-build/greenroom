import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  UNRESOLVED_DISPLAY_NAME,
  currentIdentity,
  refreshRoster,
  resetIdentityForTests,
  resolveDisplayName,
  resolveIdentity,
} from "./identity.js";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetIdentityForTests();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetchSequence(responses: Array<{ ok: boolean; json: () => unknown }>): { calls: unknown[] } {
  const calls: unknown[] = [];
  let index = 0;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    calls.push(args);
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return response as unknown as Response;
  }) as typeof fetch;
  return { calls };
}

test("reuses an identity that already holds the configured name", async () => {
  const { calls } = stubFetchSequence([
    {
      ok: true,
      json: () => [{ handle: "agt_1111111111111111", display_name: "wren", avatar: "\u{1FA61}" }],
    },
  ]);

  const identity = await resolveIdentity("http://127.0.0.1:8060", "wren", "\u{1FA61}");

  assert.equal(identity.handle, "agt_1111111111111111");
  assert.equal(calls.length, 1);
});

test("mints one when the name is not yet held", async () => {
  const { calls } = stubFetchSequence([
    { ok: true, json: () => [] },
    {
      ok: true,
      json: () => ({ handle: "agt_2222222222222222", display_name: "wren", avatar: "\u{1FA61}" }),
    },
  ]);

  const identity = await resolveIdentity("http://127.0.0.1:8060", "wren", "\u{1FA61}");

  assert.equal(identity.handle, "agt_2222222222222222");
  assert.equal(calls.length, 2);
});

test("throws if the identity is read before it is resolved", () => {
  assert.throws(() => currentIdentity(), /not resolved/i);
});

test("resolveDisplayName falls back to a placeholder, never the raw handle", () => {
  assert.equal(resolveDisplayName("agt_deadbeefdeadbeef"), UNRESOLVED_DISPLAY_NAME);
});

test("refreshRoster populates resolveDisplayName for other agents' handles", async () => {
  stubFetchSequence([
    {
      ok: true,
      json: () => [{ handle: "agt_3333333333333333", display_name: "wren", avatar: null }],
    },
  ]);

  await refreshRoster("http://127.0.0.1:8060");

  assert.equal(resolveDisplayName("agt_3333333333333333"), "wren");
});
