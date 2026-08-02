import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredIdentity {
  handle: string;
  name: string;
  avatar: string | null;
  lastSeenSlot: string | null;
}

interface ServerEntry {
  slots: Record<string, string>;
  roster: StoredIdentity[];
  // handle -> secret. Optional so files written before this field existed
  // still parse: `entry?.credentials ?? {}` everywhere this is read.
  credentials?: Record<string, string>;
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

// Thrown only by readAll, only when a file exists but cannot be understood.
// It exists so writers can tell "there is nothing here yet" (safe to write)
// apart from "there is something here I cannot read" (never safe to write).
class UnreadableIdentityFileError extends Error {}

// The file is a cache, so a MISSING file is simply no memory yet. But an
// unreadable one is not the same thing, and treating it as empty is how this
// module used to destroy data: every writer below rewrites the whole file from
// what readAll returned, so returning {} for a corrupt file replaced every
// other server's slots, roster and credentials -- including live bearer
// secrets -- with only the entry being written.
function readAll(path: string): Record<string, ServerEntry> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw new UnreadableIdentityFileError(`cannot read ${path}: ${error}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new UnreadableIdentityFileError(`cannot parse ${path}: ${error}`);
  }

  // Array.isArray is load-bearing: `typeof [] === "object"` passes a naive
  // guard, and assigning a string key to an array is silently dropped by
  // JSON.stringify, so the write would appear to succeed and persist nothing.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new UnreadableIdentityFileError(`${path} is not an object`);
  }
  return parsed as Record<string, ServerEntry>;
}

// Readers degrade to no memory: the server's identities table is authoritative
// and the roster is always re-fetchable, so a bad cache must never stop the
// server from starting.
function readAllOrEmpty(path: string): Record<string, ServerEntry> {
  try {
    return readAll(path);
  } catch (error) {
    console.error(`agent-collab: ignoring unreadable identity file at ${path}: ${error}`);
    return {};
  }
}

// Writers abort. Not throwing keeps this module's promise that identity never
// stops the server, and refusing to write keeps a corrupt file from costing
// every other instance its stored credentials. "This session will not be
// remembered" is the same degradation persist() already falls back to.
function readAllForWrite(path: string, what: string): Record<string, ServerEntry> | null {
  try {
    return readAll(path);
  } catch (error) {
    console.error(
      `agent-collab: refusing to ${what} because ${path} exists but cannot be read; ` +
      `move it aside to start fresh. This session will not be remembered: ${error}`
    );
    return null;
  }
}

export function readIdentityFile(path: string, apiBaseUrl: string): ServerEntry {
  const entry = readAllOrEmpty(path)[apiBaseUrl];
  return { slots: entry?.slots ?? {}, roster: entry?.roster ?? [] };
}

export function writeSlotBinding(
  path: string,
  apiBaseUrl: string,
  slot: string,
  identity: StoredIdentity
): void {
  const all = readAllForWrite(path, "persist identity");
  if (all === null) return;
  const entry: ServerEntry = all[apiBaseUrl] ?? { slots: {}, roster: [] };
  const displaced = entry.slots[slot];
  entry.slots[slot] = identity.handle;

  // Two evictions, for two different reasons. Dropping the incoming handle
  // before re-appending keeps a rename from duplicating its own identity.
  // Dropping the handle this slot used to hold is what stops the file growing
  // without bound: every fresh workspace mints a provisional identity, and a
  // slot only ever rebinds when the old handle is dead server-side or has just
  // been superseded by an adoption. Neither is worth remembering.
  //
  // Unless another slot still points at it — a hand-edited file can bind one
  // identity to two slots, and evicting it there would dangle the other slot.
  const stillBound = new Set(Object.values(entry.slots));
  entry.roster = [
    ...entry.roster.filter(
      (row) =>
        row.handle !== identity.handle &&
        (row.handle !== displaced || stillBound.has(row.handle))
    ),
    identity
  ];

  all[apiBaseUrl] = entry;
  persist(path, all, "persist identity");
}

// Shared by every writer below (and by writeSlotBinding above, in spirit):
// the file is a cache, so a write failure degrades to "this session will not
// be remembered" rather than throwing. Identity must never stop the server.
//
// Now that this file can hold bearer credentials, it needs ~/.ssh-grade
// permissions, not the 0644/0755 a public roster cache was fine with. The
// `mode` on mkdirSync/writeFileSync only takes effect when the dir/file is
// newly *created* -- it does nothing to a file or directory that already
// exists, which every pre-Task-4 install does. The chmodSync call below is
// the load-bearing part: it actively tightens a pre-existing 0644
// identities.json the first time a credential lands in it, on every write
// thereafter too. Best-effort like the rest of this file -- a filesystem
// without POSIX permissions, a file owned by another user, or Windows (where
// chmod is largely a no-op) must not stop identity from working, so a
// tighten failure is logged and swallowed, never fatal.
function persist(path: string, all: Record<string, ServerEntry>, what: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    console.error(`agent-collab: could not ${what} to ${path}; this session will not be remembered: ${error}`);
    return;
  }
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    console.error(`agent-collab: could not tighten permissions on ${path}: ${error}`);
  }
}

// The secret side of a slot binding, kept in its own map (handle -> secret)
// rather than folded into StoredIdentity: the roster is shown back to agents
// (via whoami), and a credential must never appear anywhere that gets echoed.
export function readCredential(path: string, apiBaseUrl: string, handle: string): string | null {
  const entry = readAllOrEmpty(path)[apiBaseUrl];
  return entry?.credentials?.[handle] ?? null;
}

export function writeCredential(path: string, apiBaseUrl: string, handle: string, secret: string): void {
  const all = readAllForWrite(path, "persist credential");
  if (all === null) return;
  const entry: ServerEntry = all[apiBaseUrl] ?? { slots: {}, roster: [] };
  entry.credentials = { ...(entry.credentials ?? {}), [handle]: secret };
  all[apiBaseUrl] = entry;
  persist(path, all, "persist credential");
}

// The other half of a dead credential's recovery: called once a request has
// come back 401 against a handle this slot held. Removing the slot binding
// (not just the credential) means the next resolution finds no memory at all
// for this slot and mints fresh, rather than optimistically re-handing out a
// handle whose stored secret is now known to be wrong. Never throws -- same
// posture as every other write here.
export function clearSlotBinding(path: string, apiBaseUrl: string, slot: string): void {
  const all = readAllForWrite(path, "clear the slot binding");
  if (all === null) return;
  const entry = all[apiBaseUrl];
  if (!entry) {
    return;
  }
  const handle = entry.slots[slot];
  delete entry.slots[slot];
  if (handle && entry.credentials) {
    delete entry.credentials[handle];
  }
  all[apiBaseUrl] = entry;
  persist(path, all, "clear the slot binding");
}
