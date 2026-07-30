// Mirrors ts-sdk-repro/src/identity.ts: the daemon is configured with a
// human-facing display name (bridge-config-{name}.json is name-keyed on
// purpose, see bridge_runtime.py), but every call the wire actually expects
// is scoped to an opaque handle. A handle is only knowable after a round
// trip, so it cannot be a module-level const computed at import time -
// every consumer reads it through currentIdentity() instead, exactly as in
// the TS adapter, so nothing here can be captured before resolveIdentity()
// has run.

export interface Identity {
  handle: string;
  displayName: string;
  avatar: string | null;
}

interface RosterEntry {
  handle: string;
  display_name: string;
  avatar: string | null;
}

let resolved: Identity | null = null;

// Populated by the same roster fetch resolveIdentity() already needs to find
// (or fail to find) itself. Reused to turn *other* agents' handles - e.g. the
// agent_handle on a presence.updated event - back into a display name for
// anything a human reads (event log, bridge state snapshot titles). Never
// hand a raw handle to a human-facing field; fall back to a placeholder
// instead while the roster is stale.
let roster = new Map<string, string>();

export const UNRESOLVED_DISPLAY_NAME = "unresolved agent";

// Identity can no longer be a module-level const: a handle is only knowable
// after a round trip. Every consumer reads it through this accessor so that
// a later plan can rebind it at runtime without touching a single call site.
export function currentIdentity(): Identity {
  if (resolved === null) {
    throw new Error("Identity is not resolved yet. Call resolveIdentity() first.");
  }
  return resolved;
}

export function resetIdentityForTests(): void {
  resolved = null;
  roster = new Map();
}

export function resolveDisplayName(handle: string): string {
  return roster.get(handle) ?? UNRESOLVED_DISPLAY_NAME;
}

function tokenHeaders(token: string): Record<string, string> {
  return token ? { "X-Agent-Token": token } : {};
}

export async function refreshRoster(apiBaseUrl: string): Promise<RosterEntry[]> {
  const rosterResponse = await fetch(`${apiBaseUrl}/identities`);
  if (!rosterResponse.ok) {
    throw new Error(`Could not read the identity roster: ${rosterResponse.status}`);
  }
  const entries = (await rosterResponse.json()) as RosterEntry[];
  roster = new Map(entries.map((entry) => [entry.handle, entry.display_name]));
  return entries;
}

export async function resolveIdentity(
  apiBaseUrl: string,
  displayName: string,
  avatar: string | null,
  token = "",
): Promise<Identity> {
  const entries = await refreshRoster(apiBaseUrl);

  const wanted = displayName.trim().toLowerCase();
  const existing = entries.find((entry) => entry.display_name === wanted);
  if (existing) {
    resolved = {
      handle: existing.handle,
      displayName: existing.display_name,
      avatar: existing.avatar,
    };
    return resolved;
  }

  const mintResponse = await fetch(`${apiBaseUrl}/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...tokenHeaders(token) },
    body: JSON.stringify({ display_name: wanted, avatar }),
  });
  if (!mintResponse.ok) {
    throw new Error(`Could not mint an identity: ${mintResponse.status}`);
  }
  const minted = (await mintResponse.json()) as RosterEntry;
  roster.set(minted.handle, minted.display_name);
  resolved = {
    handle: minted.handle,
    displayName: minted.display_name,
    avatar: minted.avatar,
  };
  return resolved;
}
