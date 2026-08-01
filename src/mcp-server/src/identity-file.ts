import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, "utf8");
  } catch (error) {
    console.error(
      `agent-collab: could not persist identity to ${path}; this session will not be remembered: ${error}`
    );
  }
}
