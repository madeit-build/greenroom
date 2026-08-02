import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import type { DiagnosticEvent, Diagnostics } from "./diagnostics.js";
import { connectSocket, type SocketStatus } from "./socket.js";

class FakeSocket extends EventEmitter {
  public sent: string[] = [];
  public closed = false;
  constructor(public url: string, public protocols: string[]) { super(); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.emit("close"); }
}

// A minimal Diagnostics double that records what was logged instead of
// touching the filesystem -- the socket must not need a real sink to prove
// it mirrors status changes and errors.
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

// The brief's reference version of this test only counts sockets after four
// 100ms windows, which is wide enough that a constant-delay implementation
// (never backs off) or one that ignores maxDelayMs (never caps) would create
// the exact same five sockets and pass anyway. Asserting the delay actually
// observed before each new socket appears is what makes this test mean what
// its name claims. initialDelayMs=10, maxDelayMs=80 backs off 10, 20, 40, 80
// and then must hold at 80 -- the fifth close is the one that would show 160
// if the cap were not enforced.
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

// `ws` only runs its own abort-and-close logic for `unexpected-response`
// when nothing is listening for it. The socket module has to listen (it
// needs the status code), which silently opts it out of that built-in
// cleanup -- so a status that is neither 401 nor 403 must still end up
// closing the attempt itself, or the connection hangs forever with no
// retry ever scheduled. This was a real defect in the brief's reference
// implementation, caught by reading ws's own source
// (node_modules/ws/lib/websocket.js) rather than assuming the comment
// above `unexpected-response` told the whole story.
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

// Restores behaviour the pre-migration code had and the first migration onto
// connectSocket silently dropped: a transport error (ECONNREFUSED, a DNS
// failure) must reach onStatus's own `detail`, not just the diagnostics log,
// because index.ts's onStatus handler is the only remaining place that
// writes the bridge-daemon state file the browser's bridge-status API reads
// `error` off of (src/agent_collab/bridge_runtime.py). Before this, a caller
// downstream of onStatus alone (no diagnostics wired) could never see why a
// reconnect loop kept failing.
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

// A close with no preceding error (an ordinary server-initiated close, or a
// clean disconnect) must not report a stale detail left over from some
// earlier, unrelated attempt -- that would misattribute a silent close to a
// transport error that has nothing to do with it.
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

// A prior attempt's error must not leak onto a later, successful attempt's
// own eventual disconnect -- `lastErrorDetail` is reset on every new `open()`
// and on every successful `open` event, not just consumed once.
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

// Distinct from the case above: here the socket has already closed and a
// reconnect timer is already ticking down when close() is called. Nothing
// guarantees a pending setTimeout stops itself; close() has to clear it
// explicitly or a socket reappears after the caller believed it was gone.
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

// The reference implementation's error handler was an empty function that
// discarded the error entirely. A reconnect loop that never succeeds has to
// be diagnosable from the log alone, so the error itself -- not just the
// status transition that follows it -- must reach diagnostics.
test("logs a transport error instead of discarding it silently", () => {
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets } = harness({ diagnostics });
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  const errorEvent = events.find((e) => e.kind === "socket.error");
  expect(errorEvent?.detail).toEqual({ message: "connect ECONNREFUSED", code: "ECONNREFUSED" });
});

test("never writes the token into a diagnostics event", () => {
  // Deliberately no fake timers and no non-terminal close here: this only
  // needs to prove the token never lands in a log line, and a scheduled
  // reconnect would leave a real setTimeout running past the end of the
  // test for no reason.
  const { diagnostics, events } = fakeDiagnostics();
  const { sockets } = harness({ diagnostics });
  sockets[0].emit("open");
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  expect(JSON.stringify(events)).not.toContain("grt_abc");
});
