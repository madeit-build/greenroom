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

import { getIdentities } from "./api.js";
import type { Diagnostics } from "./diagnostics.js";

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

// Routes through api.ts's request() (getIdentities), like every other REST
// call in this package, instead of hand-rolling its own fetch -- so a
// failure here produces the same ApiError and the same api.error diagnostics
// event as any other call, rather than being the one call site that opts out
// of both.
export async function refreshRoster(
  apiBaseUrl: string,
  identityHandle?: string | null,
  identityToken?: string | null,
  diagnostics?: Diagnostics,
): Promise<RosterEntry[]> {
  const entries = await getIdentities(apiBaseUrl, identityHandle, identityToken, diagnostics);
  roster = new Map(entries.map((entry) => [entry.handle, entry.display_name]));
  return entries;
}

// Best-effort: warms the cache so presence titles can resolve to a display
// name from the very first event. Must never block or fail startup - a
// caller whose real dependency is only the websocket feed must not have its
// connect blocked by a down/unreachable (or, on a closed-reads instance with
// no identity configured, unauthorized) HTTP API (degraded to the
// "unresolved agent" placeholder until the roster becomes reachable).
//
// This module is consumed by both bridge-daemon and the TUI. A console
// write from inside a shared package is never safe for the TUI half of that
// audience: Ink owns stdout, and a stray write here would scramble the
// rendered frame the instant a caller reaches this path. Only bridge-daemon
// calls warmRosterCache today (the TUI's room.ts calls refreshRoster
// directly instead), but that is an accident of which method each caller
// happens to use, not a guarantee -- this file has no way to know who its
// next caller will be. The failure still has to reach *somewhere* other than
// the void, per this package's own "no failure without a diagnostics event"
// rule, so it goes to `diagnostics` when the caller supplied one, and is
// otherwise dropped -- the same silent-degrade choice every other
// best-effort path in this file already makes when nothing is wired up to
// observe it.
export async function warmRosterCache(
  apiBaseUrl: string,
  identityHandle?: string | null,
  identityToken?: string | null,
  diagnostics?: Diagnostics,
): Promise<void> {
  try {
    await refreshRoster(apiBaseUrl, identityHandle, identityToken, diagnostics);
  } catch (error) {
    diagnostics?.log("roster.warm_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
