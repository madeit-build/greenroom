import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { DiagnosticEvent, Diagnostics } from "./diagnostics.js";

// Eight tests install fake timers and restore them inline at the end of the
// body, which is skipped entirely if the test throws first. A leaked fake
// clock then hangs every later test that awaits a real tick.
afterEach(() => {
  vi.useRealTimers();
});
import { connectSocket, type SocketStatus } from "./socket.js";

class FakeSocket extends EventEmitter {
  public sent: string[] = [];
  public closed = false;
  constructor(public url: string, public protocols: string[]) { super(); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.emit("close"); }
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

function harness(extra: { diagnostics?: Diagnostics } = {}) {
  const sockets: FakeSocket[] = [];
  const statuses: SocketStatus[] = [];
  const events: unknown[] = [];
  const handle = connectSocket(
    {
      websocketUrl: "ws://127.0.0.1:8060/ws",
      handle: "h-1",
      token: "grt_abc",
      initialDelayMs: 10,
      maxDelayMs: 80,
      ...extra,
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket as never;
      },
    },
    { onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) }
  );
  return { sockets, statuses, events, handle };
}

test("authenticates with the subprotocol and a handle query param", () => {
  const { sockets } = harness();
  expect(sockets[0].url).toBe("ws://127.0.0.1:8060/ws?handle=h-1");
  expect(sockets[0].protocols).toEqual(["greenroom.auth.v1", "grt_abc"]);
});

test("never puts the token in the url", () => {
  const { sockets } = harness();
  expect(sockets[0].url).not.toContain("grt_abc");
});

test("reports connected and forwards parsed events", () => {
  const { sockets, statuses, events } = harness();
  sockets[0].emit("open");
  sockets[0].emit("message", Buffer.from(JSON.stringify({ type: "thread.changed" })));
  expect(statuses).toContain("connected");
  expect(events).toEqual([{ type: "thread.changed" }]);
});

test("ignores unparseable frames instead of dying", () => {
  const { sockets, events } = harness();
  sockets[0].emit("open");
  sockets[0].emit("message", Buffer.from("{ not json"));
  expect(events).toEqual([]);
});

// Asserts the delay actually observed before each new socket appears, not
// just the eventual count, since a constant-delay or cap-ignoring
// implementation could still land on five sockets by coincidence.
test("backs off exponentially and caps", async () => {
  vi.useFakeTimers();
  const { sockets } = harness();
  const expectedDelaysMs = [10, 20, 40, 80, 80];
  for (const expectedDelayMs of expectedDelaysMs) {
    const socketCountBefore = sockets.length;
    sockets[sockets.length - 1].emit("close");
    await vi.advanceTimersByTimeAsync(expectedDelayMs - 1);
    expect(sockets.length).toBe(socketCountBefore);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets.length).toBe(socketCountBefore + 1);
  }
  vi.useRealTimers();
});

test("resets the delay after a successful connect", async () => {
  vi.useFakeTimers();
  const { sockets } = harness();
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(10);
  sockets[1].emit("open");
  sockets[1].emit("close");
  await vi.advanceTimersByTimeAsync(10);
  expect(sockets.length).toBe(3);
  vi.useRealTimers();
});

test("stops retrying on a 403 handshake refusal", async () => {
  vi.useFakeTimers();
  const { sockets, statuses } = harness();
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(statuses).toContain("unauthorized");
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

// A status that is neither 401 nor 403 must still close the attempt itself,
// since listening for unexpected-response opts this module out of ws's own
// abort-and-close cleanup.
test("retries after a non-auth unexpected-response instead of hanging forever", async () => {
  vi.useFakeTimers();
  const { sockets, statuses } = harness();
  sockets[0].emit("unexpected-response", {}, { statusCode: 500 });
  expect(sockets[0].closed).toBe(true);
  await vi.advanceTimersByTimeAsync(10);
  expect(statuses).not.toContain("unauthorized");
  expect(sockets.length).toBe(2);
  vi.useRealTimers();
});

test("closes the underlying socket on a 401/403 refusal instead of leaking it", () => {
  const { sockets } = harness();
  sockets[0].emit("unexpected-response", {}, { statusCode: 401 });
  expect(sockets[0].closed).toBe(true);
});

test("keeps retrying when the server is merely down", async () => {
  vi.useFakeTimers();
  const { sockets, statuses } = harness();
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(20);
  expect(statuses).not.toContain("unauthorized");
  expect(sockets.length).toBe(2);
  vi.useRealTimers();
});

// A transport error must reach onStatus's own `detail`, not just the
// diagnostics log, so a caller downstream of onStatus alone can still see
// why a reconnect loop kept failing.
test("carries the last transport error's message as detail on the disconnected status that follows it", () => {
  const statusCalls: Array<[string, string | undefined]> = [];
  const sockets: FakeSocket[] = [];
  connectSocket(
    {
      websocketUrl: "ws://127.0.0.1:8060/ws",
      handle: "h-1",
      token: "grt_abc",
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket as never;
      },
    },
    {
      onEvent: () => {},
      onStatus: (status, detail) => statusCalls.push([status, detail]),
    }
  );
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  sockets[0].emit("close");
  const disconnected = statusCalls.find(([status]) => status === "disconnected");
  expect(disconnected?.[1]).toBe("connect ECONNREFUSED");
});

test("does not attach an error detail to a disconnect that had no error of its own", () => {
  const statusCalls: Array<[string, string | undefined]> = [];
  const sockets: FakeSocket[] = [];
  connectSocket(
    {
      websocketUrl: "ws://127.0.0.1:8060/ws",
      handle: "h-1",
      token: "grt_abc",
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket as never;
      },
    },
    {
      onEvent: () => {},
      onStatus: (status, detail) => statusCalls.push([status, detail]),
    }
  );
  sockets[0].emit("close");
  const disconnected = statusCalls.find(([status]) => status === "disconnected");
  expect(disconnected?.[1]).toBeUndefined();
});

test("a later disconnect after a successful reconnect does not carry a stale error from an earlier attempt", async () => {
  vi.useFakeTimers();
  const statusCalls: Array<[string, string | undefined]> = [];
  const sockets: FakeSocket[] = [];
  connectSocket(
    {
      websocketUrl: "ws://127.0.0.1:8060/ws",
      handle: "h-1",
      token: "grt_abc",
      initialDelayMs: 10,
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket as never;
      },
    },
    {
      onEvent: () => {},
      onStatus: (status, detail) => statusCalls.push([status, detail]),
    }
  );
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(10);
  sockets[1].emit("open");
  sockets[1].emit("close");
  const disconnectedStatuses = statusCalls.filter(([status]) => status === "disconnected");
  expect(disconnectedStatuses.length).toBe(2);
  expect(disconnectedStatuses[0][1]).toBe("connect ECONNREFUSED");
  expect(disconnectedStatuses[1][1]).toBeUndefined();
  vi.useRealTimers();
});

test("close() stops reconnecting", async () => {
  vi.useFakeTimers();
  const { sockets, handle } = harness();
  handle.close();
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

// Unlike the case above, a reconnect timer is already ticking when close()
// is called here; nothing guarantees a pending setTimeout stops itself.
test("close() clears a pending reconnect timer instead of letting it fire", async () => {
  vi.useFakeTimers();
  const { sockets, handle } = harness();
  sockets[0].emit("close");
  handle.close();
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

test("mirrors every onStatus call to diagnostics", () => {
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets, statuses } = harness({ diagnostics });
  sockets[0].emit("open");
  const mirrored = events.filter((e) => e.kind === "socket.status").map((e) => e.detail?.status);
  expect(mirrored).toEqual(statuses);
});

test("mirrors the unauthorized status and its detail to diagnostics", () => {
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets } = harness({ diagnostics });
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  const unauthorized = events.find((e) => e.kind === "socket.status" && e.detail?.status === "unauthorized");
  expect(unauthorized?.detail?.detail).toBe("handshake refused with 403");
});

test("logs a transport error instead of discarding it silently", () => {
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets } = harness({ diagnostics });
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  const errorEvent = events.find((e) => e.kind === "socket.error");
  expect(errorEvent?.detail).toEqual({ message: "connect ECONNREFUSED", code: "ECONNREFUSED" });
});

test("never writes the token into a diagnostics event", () => {
  // No fake timers here: a scheduled reconnect would leave a real setTimeout
  // running past the end of the test for no reason.
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets } = harness({ diagnostics });
  sockets[0].emit("open");
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  expect(JSON.stringify(events)).not.toContain("grt_abc");
});
