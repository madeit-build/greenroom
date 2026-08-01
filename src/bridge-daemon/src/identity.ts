// The daemon presents a *configured* identity, if one is set
// (AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE / _TOKEN in config.ts), on the roster
// fetch below and on the WebSocket /ws feed it reads (see index.ts). It does
// not mint or resolve an identity for itself the way mcp-server's identity.ts
// does for a real API caller - there is no self-service "become someone" path
// here, only "present who you were told to be". An earlier revision of this
// file did resolve+mint a self identity purely to log it, which bought
// nothing but a log line while making startup fail whenever the HTTP API was
// unreachable, and could mint a persistent identity record on the backend as
// a side effect of a log line. Removed after review; do not re-add
// resolveIdentity()/currentIdentity() here - a configured identity is threaded
// through from config.ts instead.
//
// On an instance with reads closed (the default) and no identity configured,
// the roster fetch 401s and warmRosterCache() swallows it - the daemon still
// connects to the websocket, but presence titles never resolve past the
// placeholder. That is accepted: the bridge is an optional advanced
// component, not a caller every deployment must authenticate (see
// docs/operations.md).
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

export async function refreshRoster(
  apiBaseUrl: string,
  identityHandle?: string | null,
  identityToken?: string | null,
): Promise<RosterEntry[]> {
  // Reads close behind proof by default (AGENT_COLLAB_ANON_READ=false):
  // send the configured identity's headers when there is one, and fetch
  // unauthenticated otherwise (which only succeeds under ANON_READ).
  const headers: Record<string, string> =
    identityHandle && identityToken
      ? { "X-Identity-Handle": identityHandle, "X-Identity-Token": identityToken }
      : {};
  const rosterResponse = await fetch(`${apiBaseUrl}/identities`, { headers });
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
// function, and a down/unreachable (or, on a closed-reads instance with no
// identity configured, unauthorized) HTTP API must not prevent it from
// connecting and running (degraded to the "unresolved agent" placeholder
// until the roster becomes reachable).
export async function warmRosterCache(
  apiBaseUrl: string,
  identityHandle?: string | null,
  identityToken?: string | null,
): Promise<void> {
  try {
    await refreshRoster(apiBaseUrl, identityHandle, identityToken);
  } catch (error) {
    console.error("[bridge] failed to warm identity roster at startup; continuing offline", error);
  }
}
