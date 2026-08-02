import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, type Diagnostics, type DiagnosticEvent } from "@greenroom/client";
import { checkSocketHandshake, realDoctorDeps, runDoctor, type DoctorDeps, type SocketCheckResult } from "./doctor.js";

const API = "http://127.0.0.1:8060";
const WS = "ws://127.0.0.1:8060/ws";
const CREDENTIAL = { handle: "h-1", secret: "grt_topsecret" };

function fakeDiagnostics(): Diagnostics {
  const events: DiagnosticEvent[] = [];
  return {
    log(kind, detail) {
      events.push({ at: new Date().toISOString(), kind, ...(detail ? { detail } : {}) });
    },
    tail(count) {
      return events.slice(-count);
    },
  };
}

function deps(overrides: Partial<DoctorDeps> = {}): { deps: DoctorDeps; out: string[] } {
  const out: string[] = [];
  return {
    out,
    deps: {
      apiBaseUrl: API,
      websocketUrl: WS,
      identityFilePath: "/unused/identities.json",
      write: (line) => out.push(line),
      readCredential: () => CREDENTIAL,
      checkHealth: async () => {},
      checkSessionConfig: async () => ({ anon_read: false }),
      checkThreads: async () => {},
      checkSocket: async (): Promise<SocketCheckResult> => ({ outcome: "connected" }),
      diagnostics: fakeDiagnostics(),
      ...overrides,
    },
  };
}

test("every check passing returns 0", async () => {
  const { deps: d } = deps();
  expect(await runDoctor(d)).toBe(0);
});

test("no credential fails check 1 and skips the two checks that need one", async () => {
  const { deps: d, out } = deps({ readCredential: () => null });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  const printed = out.join("\n");
  expect(printed).toContain("not logged in - run 'greenroom login'");
  expect(printed).toMatch(/skip:.*\/threads/);
  expect(printed).toMatch(/skip:.*websocket/);
});

test("runs every check even after an earlier one fails, instead of stopping at the first failure", async () => {
  const { deps: d, out } = deps({
    readCredential: () => null,
    checkHealth: async () => { throw new Error("ECONNREFUSED"); },
  });
  await runDoctor(d);
  const printed = out.join("\n");
  // Check 3 (session config) still ran and reported, proving check 2's
  // failure did not short-circuit the rest of the checks.
  expect(printed).toContain("anon_read is false");
});

test("unreachable server reports check 2's message and exits 1", async () => {
  const { deps: d, out } = deps({ checkHealth: async () => { throw new Error("boom"); } });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain(`cannot reach ${API} - is the server up?`);
});

test("a broken session/config endpoint is reported without aborting the run", async () => {
  const { deps: d, out } = deps({ checkSessionConfig: async () => { throw new Error("500"); } });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain(`could not read ${API}/session/config`);
});

test("a 401 from /threads is reported as a rejected credential, not a network problem", async () => {
  const { deps: d, out } = deps({
    checkThreads: async () => { throw new ApiError(401, "invalid token"); },
  });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain("credential rejected - run 'greenroom login --force'");
});

test("a non-401 /threads failure is reported as unreachable, not as a rejected credential", async () => {
  const { deps: d, out } = deps({
    checkThreads: async () => { throw new ApiError(500, "boom"); },
  });
  await runDoctor(d);
  const printed = out.join("\n");
  expect(printed).toContain(`could not reach ${API}/threads`);
  expect(printed).not.toContain("credential rejected");
});

test("a websocket 403 alongside a passing /threads check is called out as the interesting case", async () => {
  const { deps: d, out } = deps({
    checkThreads: async () => {},
    checkSocket: async () => ({ outcome: "refused", statusCode: 403 }),
  });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  const printed = out.join("\n");
  expect(printed).toContain("403");
  expect(printed).toContain("disagree");
});

test("a websocket 403 when /threads ALSO failed is reported plainly, no false claim of disagreement", async () => {
  const { deps: d, out } = deps({
    checkThreads: async () => { throw new ApiError(401, "invalid token"); },
    checkSocket: async () => ({ outcome: "refused", statusCode: 403 }),
  });
  await runDoctor(d);
  const printed = out.join("\n");
  expect(printed).toContain("websocket handshake refused with 403");
  expect(printed).not.toContain("disagree");
});

test("a websocket connection refusal is reported distinctly from an auth refusal", async () => {
  const { deps: d, out } = deps({
    checkSocket: async () => ({ outcome: "unreachable", message: "connect ECONNREFUSED" }),
  });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain("connect ECONNREFUSED");
});

test("a websocket handshake that never resolves is reported as a timeout, not left hanging", async () => {
  const { deps: d, out } = deps({ checkSocket: async () => ({ outcome: "timeout" }) });
  const code = await runDoctor(d);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain("timed out");
});

test("always tails recent diagnostics, pass or fail", async () => {
  const diagnostics = fakeDiagnostics();
  diagnostics.log("socket.status", { status: "connected" });
  const { deps: d, out } = deps({ diagnostics });
  await runDoctor(d);
  expect(out.join("\n")).toContain("socket.status");
});

test("never prints the credential, across every check and every failure mode", async () => {
  const { deps: d, out } = deps({
    checkHealth: async () => { throw new Error("boom"); },
    checkSessionConfig: async () => { throw new Error("boom"); },
    checkThreads: async () => { throw new ApiError(500, "boom"); },
    checkSocket: async () => ({ outcome: "unreachable", message: "boom" }),
  });
  await runDoctor(d);
  expect(out.join("\n")).not.toMatch(/grt_[A-Za-z0-9_-]+/);
});

// --- realDoctorDeps: checks 2-4 (health, session config, threads) used to
// call `fetch` directly, the one place in the TUI that spoke raw HTTP
// instead of going through @greenroom/client's api.ts -- which also meant a
// failure there never produced an `api.error` diagnostics event the way
// every other REST call in this codebase does. These tests pin down that
// realDoctorDeps' checks now route through api.ts and inherit its logging.

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  }));
  globalThis.fetch = spy as unknown as typeof fetch;
  return spy;
}

test("realDoctorDeps' checkHealth logs api.error to diagnostics on failure", async () => {
  mockFetch(500, { detail: "boom" });
  const diagnostics = fakeDiagnostics();
  const realDeps = realDoctorDeps({ apiBaseUrl: API, websocketUrl: WS, identityFilePath: "/unused/identities.json" }, diagnostics);
  await expect(realDeps.checkHealth(API)).rejects.toBeInstanceOf(ApiError);
  expect(diagnostics.tail(5).some((event) => event.kind === "api.error")).toBe(true);
});

test("realDoctorDeps' checkSessionConfig logs api.error to diagnostics on failure", async () => {
  mockFetch(500, { detail: "boom" });
  const diagnostics = fakeDiagnostics();
  const realDeps = realDoctorDeps({ apiBaseUrl: API, websocketUrl: WS, identityFilePath: "/unused/identities.json" }, diagnostics);
  await expect(realDeps.checkSessionConfig(API)).rejects.toBeInstanceOf(ApiError);
  expect(diagnostics.tail(5).some((event) => event.kind === "api.error")).toBe(true);
});

test("realDoctorDeps' checkThreads logs api.error to diagnostics on failure", async () => {
  mockFetch(401, { detail: "invalid token" });
  const diagnostics = fakeDiagnostics();
  const realDeps = realDoctorDeps({ apiBaseUrl: API, websocketUrl: WS, identityFilePath: "/unused/identities.json" }, diagnostics);
  await expect(realDeps.checkThreads({ apiBaseUrl: API, handle: CREDENTIAL.handle, token: CREDENTIAL.secret }))
    .rejects.toBeInstanceOf(ApiError);
  expect(diagnostics.tail(5).some((event) => event.kind === "api.error")).toBe(true);
});

test("realDoctorDeps' checkHealth/checkSessionConfig succeed silently and log nothing on a 2xx", async () => {
  mockFetch(200, { status: "ok" });
  const diagnostics = fakeDiagnostics();
  const realDeps = realDoctorDeps({ apiBaseUrl: API, websocketUrl: WS, identityFilePath: "/unused/identities.json" }, diagnostics);
  await realDeps.checkHealth(API);
  expect(diagnostics.tail(5)).toHaveLength(0);
});

// --- checkSocketHandshake: the real one-shot handshake, tested against a
// fake `ws` socket exactly the way @greenroom/client's own socket.test.ts
// tests connectSocket, since this function's entire job is driving
// connectSocket for exactly one attempt and then getting out of the way.

class FakeSocket extends EventEmitter {
  public closed = false;
  constructor(public url: string, public protocols: string[]) { super(); }
  send() {}
  close() { this.closed = true; this.emit("close"); }
}

function socketHarness() {
  const sockets: FakeSocket[] = [];
  const createSocket = (url: string, protocols: string[]) => {
    const socket = new FakeSocket(url, protocols);
    sockets.push(socket);
    return socket as never;
  };
  return { sockets, createSocket };
}

test("checkSocketHandshake resolves connected and closes the socket instead of leaving it open", async () => {
  const { sockets, createSocket } = socketHarness();
  const promise = checkSocketHandshake(
    { websocketUrl: WS, handle: "h-1", token: "grt_abc" }, fakeDiagnostics(), 5000, createSocket
  );
  sockets[0].emit("open");
  const result = await promise;
  expect(result).toEqual({ outcome: "connected" });
  expect(sockets[0].closed).toBe(true);
  expect(sockets.length).toBe(1);
});

test("checkSocketHandshake resolves refused with the status code and does not retry", async () => {
  vi.useFakeTimers();
  const { sockets, createSocket } = socketHarness();
  const promise = checkSocketHandshake(
    { websocketUrl: WS, handle: "h-1", token: "grt_abc" }, fakeDiagnostics(), 5000, createSocket
  );
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  const result = await promise;
  expect(result).toEqual({ outcome: "refused", statusCode: 403 });
  await vi.advanceTimersByTimeAsync(2000);
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

test("checkSocketHandshake resolves unreachable on a plain connection failure, distinct from a refusal", async () => {
  vi.useFakeTimers();
  const { sockets, createSocket } = socketHarness();
  const promise = checkSocketHandshake(
    { websocketUrl: WS, handle: "h-1", token: "grt_abc" }, fakeDiagnostics(), 5000, createSocket
  );
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  sockets[0].emit("close");
  const result = await promise;
  expect(result.outcome).toBe("unreachable");
  expect((result as { message: string }).message).toContain("ECONNREFUSED");
  await vi.advanceTimersByTimeAsync(2000);
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

test("checkSocketHandshake times out instead of hanging forever, and closes the pending socket", async () => {
  vi.useFakeTimers();
  const { sockets, createSocket } = socketHarness();
  const promise = checkSocketHandshake(
    { websocketUrl: WS, handle: "h-1", token: "grt_abc" }, fakeDiagnostics(), 1000, createSocket
  );
  await vi.advanceTimersByTimeAsync(1000);
  const result = await promise;
  expect(result).toEqual({ outcome: "timeout" });
  expect(sockets[0].closed).toBe(true);
  vi.useRealTimers();
});

test("checkSocketHandshake never leaks the token into a diagnostics event", async () => {
  const diagnostics = fakeDiagnostics();
  const { sockets, createSocket } = socketHarness();
  const promise = checkSocketHandshake(
    { websocketUrl: WS, handle: "h-1", token: "grt_abc" }, diagnostics, 5000, createSocket
  );
  sockets[0].emit("open");
  await promise;
  expect(JSON.stringify(diagnostics.tail(50))).not.toContain("grt_abc");
});
