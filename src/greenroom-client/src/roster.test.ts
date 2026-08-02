import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { DiagnosticEvent, Diagnostics } from "./diagnostics.js";
import {
  UNRESOLVED_DISPLAY_NAME,
  refreshRoster,
  resetRosterForTests,
  resolveDisplayName,
  warmRosterCache,
} from "./roster.js";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetRosterForTests();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

// Matches api.test.ts's own mockFetch: refreshRoster now goes through
// api.ts's request(), which calls `.json().catch(...)` on the response --
// that requires a real Promise-returning `.json()`, not the plain
// synchronous stub this file used before the migration onto api.ts.
function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async (_url?: string, _init?: RequestInit) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

function fakeDiagnostics(): { diagnostics: Diagnostics; events: DiagnosticEvent[] } {
  const events: DiagnosticEvent[] = [];
  return {
    diagnostics: {
      log(kind, detail) {
        events.push({ at: new Date().toISOString(), kind, ...(detail ? { detail } : {}) });
      },
      tail(count) {
        return events.slice(-count);
      },
    },
    events,
  };
}

test("resolveDisplayName falls back to a placeholder, never the raw handle", () => {
  expect(resolveDisplayName("agt_deadbeefdeadbeef")).toBe(UNRESOLVED_DISPLAY_NAME);
});

test("refreshRoster populates resolveDisplayName for other agents' handles", async () => {
  mockFetch(200, [{ handle: "agt_3333333333333333", display_name: "wren", avatar: null }]);

  await refreshRoster("http://127.0.0.1:8060");

  expect(resolveDisplayName("agt_3333333333333333")).toBe("wren");
});

// Regression guard: the daemon makes no authenticated calls by default and
// depends on nothing but the websocket feed to run. warmRosterCache() must
// swallow a down/unreachable (or, on a closed-reads instance with no
// identity configured, unauthorized) HTTP API rather than let it propagate,
// or startup would become fatal on exactly the dependency this daemon is
// supposed to be able to run without.
test("warmRosterCache does not throw when the HTTP API is unreachable, so startup can continue", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));

  await expect(warmRosterCache("http://127.0.0.1:8060")).resolves.toBeUndefined();

  // Roster stays empty and resolution degrades to the placeholder instead of
  // the daemon crashing or ever surfacing a raw handle.
  expect(resolveDisplayName("agt_4444444444444444")).toBe(UNRESOLVED_DISPLAY_NAME);
});

// A configured bridge identity (AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE/_TOKEN)
// must prove itself on the roster fetch the same as any other caller, now
// that GET /identities closes behind proof by default. Without this, a
// bridge pointed at a closed-reads instance would 401 even when it was
// handed valid credentials, because the headers would never leave this file.
test("refreshRoster sends X-Identity-Handle/X-Identity-Token when a bridge identity is configured", async () => {
  const spy = mockFetch(200, []);

  await refreshRoster("http://127.0.0.1:8060", "agt_bridge0000000000", "grt_bridgesecret");

  expect(spy).toHaveBeenCalledTimes(1);
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/identities");
  const headers = new Headers(init.headers);
  expect(headers.get("X-Identity-Handle")).toBe("agt_bridge0000000000");
  expect(headers.get("X-Identity-Token")).toBe("grt_bridgesecret");
});

// The unconfigured case (existing behaviour, exercised elsewhere in this
// file) must keep sending no auth headers at all -- only works against an
// ANON_READ instance, and that's the point: presenting no identity must not
// silently become presenting empty-string headers.
test("refreshRoster sends no identity headers when unconfigured", async () => {
  const spy = mockFetch(200, []);

  await refreshRoster("http://127.0.0.1:8060");

  expect(spy).toHaveBeenCalledTimes(1);
  const [, init] = spy.mock.calls[0] as [string, RequestInit];
  const headers = new Headers(init.headers);
  expect(headers.has("X-Identity-Handle")).toBe(false);
  expect(headers.has("X-Identity-Token")).toBe(false);
});

// refreshRoster is no longer the one REST call in the package that bypasses
// api.ts -- a non-2xx response now produces the same ApiError every other
// call in this package produces, instead of a hand-rolled Error.
test("a non-2xx response raises the same ApiError every other call in this package raises", async () => {
  mockFetch(500, { detail: "boom" });

  await expect(refreshRoster("http://127.0.0.1:8060")).rejects.toMatchObject({ name: "ApiError", status: 500 });
});

// This module is shared by bridge-daemon and the TUI. Ink owns stdout for
// the TUI half of that audience, so a console write from in here would
// scramble the rendered frame -- warmRosterCache's failure has to reach
// diagnostics instead, never the console, regardless of which caller hit it.
test("warmRosterCache logs its failure to diagnostics instead of the console", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
  const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const { diagnostics, events } = fakeDiagnostics();

  await warmRosterCache("http://127.0.0.1:8060", null, null, diagnostics);

  expect(events.some((event) => event.kind === "roster.warm_failed")).toBe(true);
  expect(consoleSpy).not.toHaveBeenCalled();
});

// Diagnostics is optional everywhere else in this package, and this call
// path must degrade the same way when nothing is wired up to observe it --
// silently, never by falling back to console.error.
test("warmRosterCache never writes to the console even with no diagnostics supplied", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
  const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  await warmRosterCache("http://127.0.0.1:8060");

  expect(consoleSpy).not.toHaveBeenCalled();
});
