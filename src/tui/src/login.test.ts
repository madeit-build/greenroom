import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { readHumanCredential } from "@greenroom/client";
import { runLogin } from "./login.js";

const API = "http://127.0.0.1:8060";
let dir: string;
let path: string;
let out: string[];

function deps(overrides: Partial<Parameters<typeof runLogin>[0]> = {}) {
  return {
    apiBaseUrl: API,
    identityFilePath: path,
    prompt: async () => "matt",
    mint: async (_base: string, name: string) => ({ handle: "h-1", display_name: name, credential: "grt_secret" }),
    write: (line: string) => out.push(line),
    ...overrides,
  } as Parameters<typeof runLogin>[0];
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "greenroom-login-"));
  path = join(dir, "identities.json");
  out = [];
});

test("mints and stores the credential", async () => {
  const code = await runLogin(deps(), { force: false });
  expect(code).toBe(0);
  expect(readHumanCredential(path, API)).toEqual({ handle: "h-1", secret: "grt_secret" });
});

test("never prints the credential", async () => {
  await runLogin(deps(), { force: false });
  expect(out.join("\n")).not.toContain("grt_secret");
});

test("prints the handle so the human can find themselves on the roster", async () => {
  await runLogin(deps(), { force: false });
  expect(out.join("\n")).toContain("h-1");
});

test("refuses a second login without --force and does not re-mint", async () => {
  await runLogin(deps(), { force: false });
  const mint = vi.fn();
  const code = await runLogin(deps({ mint: mint as never }), { force: false });
  expect(code).toBe(1);
  expect(mint).not.toHaveBeenCalled();
  expect(out.join("\n")).toContain("--force");
});

test("--force replaces the stored credential", async () => {
  await runLogin(deps(), { force: false });
  const code = await runLogin(
    deps({ mint: async () => ({ handle: "h-2", display_name: "matt2", credential: "grt_second" }) }),
    { force: true }
  );
  expect(code).toBe(0);
  expect(readHumanCredential(path, API)?.handle).toBe("h-2");
});

test("rejects an empty name without calling the server", async () => {
  const mint = vi.fn();
  const code = await runLogin(deps({ prompt: async () => "   ", mint: mint as never }), { force: false });
  expect(code).toBe(1);
  expect(mint).not.toHaveBeenCalled();
});

test("reports a taken name without a stack trace", async () => {
  const { ApiError } = await import("@greenroom/client");
  const code = await runLogin(
    deps({ mint: async () => { throw new ApiError(409, "Display name already taken."); } }),
    { force: false }
  );
  expect(code).toBe(1);
  expect(out.join("\n")).toContain("Display name already taken.");
});

// The brief's reference runLogin wrapped the mint call and the credential
// write in one try/catch, so any failure that was not an ApiError -- including
// a write failure -- was reported as "Could not reach <apiBaseUrl>". That is
// wrong (the server answered fine; the mint already succeeded) and
// unactionable (there is nothing about the network to fix). The four tests
// below force writeHumanCredential to fail after a successful mint and check
// that the message names the real problem instead.

test("reports a write failure distinctly from a network failure, and does not blame the server", async () => {
  // A directory sitting at the target path makes writeHumanCredential's
  // internal readAll() hit a non-ENOENT fs error (EISDIR), which it wraps in
  // CredentialStoreError -- see src/greenroom-client/src/credentials.ts.
  mkdirSync(path, { recursive: true });
  const code = await runLogin(deps(), { force: false });
  expect(code).toBe(1);
  const printed = out.join("\n");
  expect(printed).not.toContain(`Could not reach ${API}`);
  expect(printed).toContain("could not save the credential");
});

test("names the minted handle when the credential write fails, but never the secret", async () => {
  mkdirSync(path, { recursive: true });
  await runLogin(deps(), { force: false });
  const printed = out.join("\n");
  expect(printed).toContain("h-1");
  expect(printed).not.toContain("grt_secret");
});

test("reports a corrupt identity file honestly instead of as a network problem", async () => {
  // Malformed but non-empty JSON makes writeHumanCredential's readAll() throw
  // a bare JSON.parse SyntaxError, not a CredentialStoreError -- the login
  // catch handler has to recognize both as "the write failed", not just the
  // one it knows the name of.
  writeFileSync(path, "{ not json, but not empty either");
  const code = await runLogin(deps(), { force: false });
  expect(code).toBe(1);
  const printed = out.join("\n");
  expect(printed).not.toContain(`Could not reach ${API}`);
  expect(printed).toContain("could not save the credential");
});

test("never prints a credential when the write fails, across every output line", async () => {
  mkdirSync(path, { recursive: true });
  await runLogin(deps(), { force: false });
  expect(out.join("\n")).not.toMatch(/grt_[A-Za-z0-9_-]+/);
});
