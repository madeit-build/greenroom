import { AGENT_TOKEN, API_BASE_URL } from "./config.js";

// The token header is built here rather than imported from api.ts on purpose:
// api.ts reads currentIdentity() to stamp X-Identity-Handle, so importing its
// helpers back into this module would close a cycle.
function tokenHeaders(): Record<string, string> {
  return AGENT_TOKEN ? { "X-Agent-Token": AGENT_TOKEN } : {};
}

export interface Identity {
  handle: string;
  displayName: string;
  avatar: string | null;
}

let resolved: Identity | null = null;

// Identity can no longer be a module-level const: a handle is only knowable
// after a round trip. Every consumer reads it through this accessor so that
// plan 2 can rebind it at runtime without touching a single call site.
export function currentIdentity(): Identity {
  if (resolved === null) {
    throw new Error("Identity is not resolved yet. Call resolveIdentity() first.");
  }
  return resolved;
}

export function resetIdentityForTests(): void {
  resolved = null;
}

export async function resolveIdentity(
  displayName: string,
  avatar: string | null
): Promise<Identity> {
  const rosterResponse = await fetch(`${API_BASE_URL}/identities`);
  if (!rosterResponse.ok) {
    throw new Error(`Could not read the identity roster: ${rosterResponse.status}`);
  }
  const roster = (await rosterResponse.json()) as Array<{
    handle: string;
    display_name: string;
    avatar: string | null;
  }>;

  const wanted = displayName.trim().toLowerCase();
  const existing = roster.find((entry) => entry.display_name === wanted);
  if (existing) {
    resolved = {
      handle: existing.handle,
      displayName: existing.display_name,
      avatar: existing.avatar
    };
    return resolved;
  }

  const mintResponse = await fetch(`${API_BASE_URL}/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...tokenHeaders() },
    body: JSON.stringify({ display_name: wanted, avatar })
  });
  if (!mintResponse.ok) {
    throw new Error(`Could not mint an identity: ${mintResponse.status}`);
  }
  const minted = (await mintResponse.json()) as {
    handle: string;
    display_name: string;
    avatar: string | null;
  };
  resolved = {
    handle: minted.handle,
    displayName: minted.display_name,
    avatar: minted.avatar
  };
  return resolved;
}
