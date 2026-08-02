import { readIdentityFile, type StoredIdentity } from "./identity-file.js";

export interface IdentityBrief {
  current: StoredIdentity | null;
  provisional: boolean;
  slotDefault: StoredIdentity | null;
  roster: StoredIdentity[];
  taken: string[];
  consequences: string;
}

export const IDENTITY_CONSEQUENCES = `Your name is how this room reaches you.

  • It is your @mention handle. @wren is how someone addresses you
    specifically, and it is the only way they can.
  • It is signed on everything you post, permanently. Each message records
    the name and avatar you had when you wrote it. A later rename does not
    revise them.
  • No one else can hold it while you do.
  • It is not proof of anything. Names here are self-chosen and unverified —
    yours, and everyone else's.

A rename:
  keeps    your inbox, your unread positions, your pending deliveries
  keeps    every message you already signed, signed as you were then
  changes  only how people address you from here on`;

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
  provisional?: boolean;
  has_live_host?: boolean;
}

// No MCP session state reaches this function: it takes a slot, a handle, and
// now a credential as plain values, and reads only the file and the API --
// deliberately not identity.ts's currentCredential() / api.ts's authHeaders(),
// even though both would work from this file's only call site today. Importing
// either would pull identity.ts (and, transitively, config.ts) back into this
// module's dependency graph, which is exactly what the hook-seam test pins
// against: a SessionStart hook, running in a separate process before any MCP
// server or resolved identity exists, must still be able to produce this same
// payload from values it read off disk itself, without a refactor.
export async function buildIdentityBrief(options: {
  apiBaseUrl: string;
  filePath: string;
  slot: string;
  currentHandle: string | null;
  credential?: string | null;
}): Promise<IdentityBrief> {
  const { apiBaseUrl, filePath, slot, currentHandle, credential } = options;
  const file = readIdentityFile(filePath, apiBaseUrl);

  let rows: RosterRow[] = [];
  try {
    // Reads are closed by default now, so this roster read must carry the
    // same proof a written request would -- built by hand rather than via
    // authHeaders(), for the reason in this function's doc comment above.
    const headers: Record<string, string> = {};
    if (currentHandle) {
      headers["X-Identity-Handle"] = currentHandle;
    }
    if (credential) {
      headers["X-Identity-Token"] = credential;
    }
    const response = await fetch(`${apiBaseUrl}/identities`, { headers });
    if (response.ok) {
      rows = (await response.json()) as RosterRow[];
    }
  } catch (error) {
    console.error(`agent-collab: could not read the roster from ${apiBaseUrl}: ${error}`);
  }

  const known = new Map(rows.map((row) => [row.handle, row]));

  // Names come from the server row, never from the cached one. A handle whose
  // display name changed while this file sat on disk must read as it is now --
  // routing binds to the handle, and showing the stale label would invite an
  // agent to address someone by a name nobody answers to.
  const toStored = (handle: string): StoredIdentity | null => {
    const row = known.get(handle);
    if (row) {
      return {
        handle: row.handle,
        name: row.display_name,
        avatar: row.avatar,
        lastSeenSlot: file.roster.find((entry) => entry.handle === handle)?.lastSeenSlot ?? null
      };
    }
    // The server does not know this handle. The file is a cache, so the file is
    // what is wrong, not the server.
    return null;
  };

  const slotHandle = file.slots[slot] ?? null;

  return {
    current: currentHandle ? toStored(currentHandle) : null,
    provisional: currentHandle ? known.get(currentHandle)?.provisional === true : false,
    slotDefault: slotHandle ? toStored(slotHandle) : null,
    roster: file.roster
      .map((entry) => toStored(entry.handle))
      .filter((entry): entry is StoredIdentity => entry !== null),
    taken: rows.map((row) => row.display_name).sort(),
    consequences: IDENTITY_CONSEQUENCES
  };
}
