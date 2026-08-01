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

// The file is a cache. The server's identities table is authoritative and the
// roster is always re-fetchable, so every failure here degrades to "no memory"
// rather than to a crash. Identity must never stop the server from starting.
function readAll(path: string): Record<string, ServerEntry> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`agent-collab: ignoring unreadable identity file at ${path}: ${error}`);
    }
    return {};
  }
}

export function readIdentityFile(path: string, apiBaseUrl: string): ServerEntry {
  const entry = readAll(path)[apiBaseUrl];
  return { slots: entry?.slots ?? {}, roster: entry?.roster ?? [] };
}

export function writeSlotBinding(
  path: string,
  apiBaseUrl: string,
  slot: string,
  identity: StoredIdentity
): void {
  const all = readAll(path);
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
  const entry = readAll(path)[apiBaseUrl];
  return entry?.credentials?.[handle] ?? null;
}

export function writeCredential(path: string, apiBaseUrl: string, handle: string, secret: string): void {
  const all = readAll(path);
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
  const all = readAll(path);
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
