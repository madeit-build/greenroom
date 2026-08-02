// A caller (bridge-daemon today, the TUI later) presents a *configured*
// identity, if one is set, on the roster fetch below and on the WebSocket
// /ws feed it reads via connectSocket. This module does not mint or resolve
// an identity for itself the way mcp-server's identity.ts does for a real
// API caller - there is no self-service "become someone" path here, only
// "present who you were told to be". An earlier revision of this file (when
// it lived in the bridge daemon) did resolve+mint a self identity purely to
// log it, which bought nothing but a log line while making startup fail
// whenever the HTTP API was unreachable, and could mint a persistent
// identity record on the backend as a side effect of a log line. Removed
// after review; do not re-add resolveIdentity()/currentIdentity() here - a
// configured identity is threaded through from the caller's own config
// instead.
//
// On an instance with reads closed (the default) and no identity configured,
// the roster fetch 401s and warmRosterCache() swallows it - a caller that
// depends on nothing else can still connect to the websocket, with presence
// titles never resolving past the placeholder. That is accepted: not every
// caller is expected to authenticate just to resolve display names (see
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
// name from the very first event. Must never block or fail startup - a
// caller whose real dependency is only the websocket feed must not have its
// connect blocked by a down/unreachable (or, on a closed-reads instance with
// no identity configured, unauthorized) HTTP API (degraded to the
// "unresolved agent" placeholder until the roster becomes reachable).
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
