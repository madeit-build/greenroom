import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { CredentialStoreError, readHumanCredential, writeHumanCredential } from "./credentials.js";

const API = "http://127.0.0.1:8060";
let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "greenroom-cred-"));
  path = join(dir, "nested", "identities.json");
});

test("returns null when the file does not exist", () => {
  expect(readHumanCredential(path, API)).toBeNull();
});

test("round-trips a credential", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  expect(readHumanCredential(path, API)).toEqual({ handle: "h-1", secret: "grt_abc" });
});

test("keys by server, so two instances do not collide", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  writeHumanCredential(path, "http://example:9999", { handle: "h-2", secret: "grt_xyz" });
  expect(readHumanCredential(path, API)?.handle).toBe("h-1");
  expect(readHumanCredential(path, "http://example:9999")?.handle).toBe("h-2");
});

test("never disturbs agent slots or the agent credential map", () => {
  // A separate file from `path` (which lives under dir/nested/): this one
  // sits directly in dir, standing in for a pre-existing identities.json
  // that already has an agent's slot and credential in it.
  const shared = join(dir, "identities.json");
  writeFileSync(
    shared,
    JSON.stringify({ [API]: { slots: { "/w": "agent-1" }, roster: [], credentials: { "agent-1": "grt_agent" } } })
  );

  writeHumanCredential(shared, API, { handle: "h-1", secret: "grt_human" });

  const parsed = JSON.parse(readFileSync(shared, "utf8"));
  expect(parsed[API].slots).toEqual({ "/w": "agent-1" });
  expect(parsed[API].credentials).toEqual({ "agent-1": "grt_agent" });
  expect(parsed[API].human).toEqual({ handle: "h-1", secret: "grt_human" });
});

test("writes the file 0600 and the directory 0700", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
});

test("tightens permissions on a file that already exists too loose", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  // writeFileSync's `mode` option only applies when a file is newly
  // created, so an existing file must be forced loose with chmodSync
  // directly to actually exercise the tighten below.
  chmodSync(path, 0o644);
  expect(statSync(path).mode & 0o777).toBe(0o644);

  writeHumanCredential(path, API, { handle: "h-2", secret: "grt_def" });

  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("degrades to null on unparseable content rather than throwing", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  writeFileSync(path, "{ not json", { mode: 0o600 });
  expect(readHumanCredential(path, API)).toBeNull();
});

test("throws on malformed JSON and leaves the file's bytes unchanged, rather than destroying its contents", () => {
  const shared = join(dir, "identities.json");
  writeFileSync(shared, "{ not json, but not empty either");

  expect(() => writeHumanCredential(shared, API, { handle: "h-1", secret: "grt_human" })).toThrow();

  // A blind write would have replaced this with `{ "<API>": { human: ... } }`,
  // discarding whatever agent slots or credentials the corrupt file held.
  // Throwing instead of writing leaves the original bytes -- and whatever
  // they were hiding -- untouched. Writes throw now; the caller (Task 7's
  // `greenroom login`) decides what the human sees, rather than the write
  // silently no-oping.
  expect(readFileSync(shared, "utf8")).toBe("{ not json, but not empty either");
});

describe("a top-level JSON value that is not a plain object", () => {
  const cases: Array<[string, string]> = [
    ["array", JSON.stringify([{ handle: "agent-1" }])],
    ["string", JSON.stringify("not an object")],
    ["number", JSON.stringify(42)]
  ];

  for (const [label, raw] of cases) {
    test(`writeHumanCredential throws CredentialStoreError for a top-level ${label}, bytes unchanged`, () => {
      const shared = join(dir, "identities.json");
      writeFileSync(shared, raw);

      expect(() => writeHumanCredential(shared, API, { handle: "h-1", secret: "grt_human" })).toThrow(
        CredentialStoreError
      );

      // The bug this guards: typeof [] === "object" and [] !== null, so a
      // guard without Array.isArray lets an array through. writeHumanCredential
      // would then assign a string key onto it, JSON.stringify would keep only
      // its numeric indices, and the credential would vanish with nothing
      // thrown and nothing logged -- silent data loss, worse than a crash.
      expect(readFileSync(shared, "utf8")).toBe(raw);
    });

    test(`readHumanCredential returns null (not throwing) for a top-level ${label}`, () => {
      const shared = join(dir, "identities.json");
      writeFileSync(shared, raw);
      expect(readHumanCredential(shared, API)).toBeNull();
    });
  }
});

test("writeHumanCredential throws CredentialStoreError when the target path is unreadable, and never writes", () => {
  // A directory at the target path is a portable way to force a non-ENOENT
  // read failure (EISDIR) without depending on permission bits, which root
  // or some CI runners ignore.
  mkdirSync(path, { recursive: true });

  expect(() => writeHumanCredential(path, API, { handle: "h-1", secret: "grt_human" })).toThrow(
    CredentialStoreError
  );
  expect(statSync(path).isDirectory()).toBe(true);
});

test("readHumanCredential returns null (not throwing) when the target path is unreadable", () => {
  mkdirSync(path, { recursive: true });
  expect(readHumanCredential(path, API)).toBeNull();
});
