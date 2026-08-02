import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface HumanCredential {
  handle: string;
  secret: string;
}

export class CredentialStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialStoreError";
  }
}

interface ServerEntry {
  slots?: Record<string, string>;
  roster?: unknown[];
  credentials?: Record<string, string>;
  // The human's credential. Deliberately not folded into `credentials`,
  // which is keyed by agent handle: a TUI posting as an agent would make
  // the roster misreport who is in the room and leave thread history
  // unattributable after the fact. Keeping the two apart is structural,
  // not conventional.
  human?: HumanCredential;
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

// Reads degrade, writes throw (see readHumanCredential / writeHumanCredential
// below). This function draws the line between the two failure classes a
// caller needs to tell apart:
//   - ENOENT: the file does not exist yet. Safe to treat as empty -- there
//     is nothing to lose.
//   - any other read error, or a top-level JSON value that is not a plain
//     object: the file exists and might still hold another server's agent
//     slots and credentials, but we could not safely inspect it. Throws
//     CredentialStoreError so a write never overwrites data it could not
//     first read. JSON.parse failures (malformed syntax) are left to
//     propagate as-is rather than wrapped, since they already say enough.
function readAll(path: string): Record<string, ServerEntry> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw new CredentialStoreError(`could not read identity file at ${path}: ${(error as Error).message}`);
  }
  const parsed = JSON.parse(raw);
  // Array.isArray matters here: typeof [] === "object" and [] !== null, so
  // without it a top-level JSON array slips past this guard.
  // writeHumanCredential would then assign a string key onto the array,
  // JSON.stringify would serialize only its numeric indices, and the
  // credential would vanish with nothing thrown and nothing logged --
  // silent data loss, worse than any error this function could raise.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CredentialStoreError(`identity file at ${path} does not contain a JSON object`);
  }
  return parsed;
}

export function readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null {
  let entry: ServerEntry | undefined;
  try {
    entry = readAll(path)[apiBaseUrl];
  } catch {
    // The file is a cache; the server is authoritative. Reading is
    // non-destructive, so every failure here degrades to "no credential"
    // rather than a crash.
    return null;
  }
  const human = entry?.human;
  if (!human || typeof human.handle !== "string" || typeof human.secret !== "string") {
    return null;
  }
  return { handle: human.handle, secret: human.secret };
}

// Unlike readHumanCredential, nothing here is caught. A caller such as
// `greenroom login` (which mints a credential and then tells a human they
// are logged in) needs a thrown error to know the promise it is about to
// make is false; a void return on failure would make that statement a lie.
// The thrown error carries the path, never the handle or secret -- the
// caller decides what the human sees.
export function writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void {
  const all = readAll(path);
  all[apiBaseUrl] = { ...(all[apiBaseUrl] ?? {}), human: credential };

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });

  // Load-bearing: the mode option on writeFileSync only applies at file
  // creation, so a file that already existed at a looser mode would keep
  // it without this active tighten.
  chmodSync(path, 0o600);
}
