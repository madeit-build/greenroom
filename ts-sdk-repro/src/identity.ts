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

// These live here rather than in config.ts because both read the resolved
// identity: a handle (and the display name it resolved to, which may differ
// in case from the AGENT_NAME seed) is only knowable after resolveIdentity()
// completes, which is too late for a module-level const in config.ts. Putting
// them in config.ts would also mean config.ts importing currentIdentity()
// from here, closing an import cycle with identity.ts's own import of
// AGENT_TOKEN/API_BASE_URL from config.ts — the exact hazard tokenHeaders()
// above was written to avoid. Do not move them back.
export function hostId(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_ID ?? `ts-sdk-${currentIdentity().handle}-${process.pid}`;
}

export function hostDisplayName(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${currentIdentity().displayName} MCP`;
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
