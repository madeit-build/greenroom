// Presents only the identity a caller already has; never mints or resolves
// one of its own, so a down HTTP API can never block startup.
// presence.updated events carry other agents' opaque agent_handle values, and
// those must never reach a human-facing title or log line raw.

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

// Routes through api.ts's request(), like every other REST call in this
// package, so a failure here produces the same ApiError and api.error
// diagnostics event as any other call.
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

// Best-effort: must never throw, so a caller whose real dependency is only
// the websocket feed is never blocked by a down or unauthorized HTTP API.
// Failures go to diagnostics when supplied and are otherwise dropped; this
// module is shared with the TUI, so it must never write to the console since
// Ink owns stdout.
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
