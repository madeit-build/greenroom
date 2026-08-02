import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { createDiagnostics, redact } from "./diagnostics.js";

let path: string;

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "greenroom-diag-")), "events.jsonl");
});

test("appends one json object per line", () => {
  const diagnostics = createDiagnostics(path);
  diagnostics.log("socket.status", { status: "connected" });
  diagnostics.log("socket.status", { status: "disconnected" });
  const lines = readFileSync(path, "utf8").trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[0])).toMatchObject({ kind: "socket.status", detail: { status: "connected" } });
});

test("stamps every event with a timestamp", () => {
  createDiagnostics(path).log("socket.status");
  const parsed = JSON.parse(readFileSync(path, "utf8").trim());
  expect(Date.parse(parsed.at)).not.toBeNaN();
});

test("redacts anything that looks like a credential", () => {
  createDiagnostics(path).log("api.error", { url: "http://x/threads?token=grt_abcDEF123-_x" });
  expect(readFileSync(path, "utf8")).not.toContain("grt_abcDEF123");
  expect(readFileSync(path, "utf8")).toContain("grt_***");
});

test("redacts by key name even when the value looks innocuous", () => {
  createDiagnostics(path).log("api.error", { token: "hunter2", secret: "s", credential: "c", authorization: "a" });
  const written = readFileSync(path, "utf8");
  for (const leaked of ["hunter2", '"s"', '"c"', '"a"']) {
    expect(written).not.toContain(leaked);
  }
});

test("redacts nested structures", () => {
  createDiagnostics(path).log("api.error", { request: { headers: { "X-Identity-Token": "grt_deep" } } });
  expect(readFileSync(path, "utf8")).not.toContain("grt_deep");
});

test("tail returns the most recent events, newest last", () => {
  const diagnostics = createDiagnostics(path);
  for (let i = 0; i < 10; i += 1) diagnostics.log("tick", { i });
  const tail = diagnostics.tail(3);
  expect(tail).toHaveLength(3);
  expect(tail.at(-1)?.detail).toEqual({ i: 9 });
});

test("an unwritable path degrades to a no-op instead of throwing", () => {
  // A regular file standing where a parent directory should be. mkdir then
  // fails ENOTDIR on every platform and for root too, unlike a real system
  // path such as /proc, which behaves differently per OS and hung CI for ten
  // minutes on Linux while passing instantly on macOS.
  const blocker = join(mkdtempSync(join(tmpdir(), "greenroom-blocked-")), "not-a-directory");
  writeFileSync(blocker, "");
  const diagnostics = createDiagnostics(join(blocker, "events.jsonl"));
  expect(() => diagnostics.log("socket.status")).not.toThrow();
  expect(diagnostics.tail(5)).toEqual([]);
});

test("a null path disables logging entirely", () => {
  const diagnostics = createDiagnostics(null);
  expect(() => diagnostics.log("socket.status")).not.toThrow();
  expect(diagnostics.tail(5)).toEqual([]);
});

test("tail survives a corrupt line", () => {
  const diagnostics = createDiagnostics(path);
  diagnostics.log("tick", { i: 1 });
  writeFileSync(path, `${readFileSync(path, "utf8")}{ not json\n`);
  diagnostics.log("tick", { i: 2 });
  expect(diagnostics.tail(5)).toHaveLength(2);
});

test("redacts the kind argument, not just the detail", () => {
  createDiagnostics(path).log("socket refused with grt_leakedInKind");
  expect(readFileSync(path, "utf8")).not.toContain("grt_leakedInKind");
  expect(readFileSync(path, "utf8")).toContain("grt_***");
});

test("tightens permissions on a log file that already exists too loose", () => {
  writeFileSync(path, "", { mode: 0o644 });
  createDiagnostics(path).log("tick");
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

// redact() recurses through `detail` with no cycle detection, so a circular
// structure must not escape log()'s own try and break the "diagnostics never
// fails the caller" contract.
test("a circular detail does not throw out of log()", () => {
  const diagnostics = createDiagnostics(path);
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  expect(() => diagnostics.log("tick", circular)).not.toThrow();
});

test("redact is exported and pure", () => {
  const input = { token: "grt_abc", nested: { keep: "fine" } };
  expect(redact(input)).toEqual({ token: "grt_***", nested: { keep: "fine" } });
  expect(input.token).toBe("grt_abc");
});
