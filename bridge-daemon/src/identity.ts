// The daemon does not authenticate to the HTTP API: it only ever reads the
// unauthenticated WebSocket /ws feed and writes local files (see index.ts),
// so it has no need to resolve a handle *for itself* the way ts-sdk-repro's
// identity.ts does for a real API caller. An earlier revision of this file
// did resolve+mint a self identity purely to log it, which bought nothing
// but a log line while making startup fail whenever the HTTP API was
// unreachable, and could mint a persistent identity record on the backend
// as a side effect of a log line. Removed after review; do not re-add
// resolveIdentity()/currentIdentity() here without a real caller that needs
// to send X-Identity-Handle on an authenticated request.
//
// What remains genuinely earns its keep: presence.updated events carry
// *other* agents' opaque agent_handle values (PresenceRecord was renamed
// upstream), and those must never reach a human-facing title/log line raw.
// This module resolves such handles back to a display name via the
// identity roster, falling back to a placeholder - never the handle -
// while the roster is stale or unreachable.

interface RosterEntry {
  handle: string;
  display_name: string;
  avatar: string | null;
}

let roster = new Map<string, string>();

export const UNRESOLVED_DISPLAY_NAME = "unresolved agent";

export function resolveDisplayName(handle: string): string {
  return roster.get(handle) ?? UNRESOLVED_DISPLAY_NAME;
}

export function resetRosterForTests(): void {
  roster = new Map();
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

// Best-effort: warms the cache so presence titles can resolve to a display
// name from the very first event. Must never block or fail startup - the
// websocket feed is the only thing this daemon actually depends on to
// function, and a down/unreachable HTTP API must not prevent it from
// connecting and running (degraded to the "unresolved agent" placeholder
// until the roster becomes reachable).
export async function warmRosterCache(apiBaseUrl: string): Promise<void> {
  try {
    await refreshRoster(apiBaseUrl);
  } catch (error) {
    console.error("[bridge] failed to warm identity roster at startup; continuing offline", error);
  }
}
