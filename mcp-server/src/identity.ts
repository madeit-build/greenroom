import { AGENT_TOKEN, API_BASE_URL } from "./config.js";
import { harnessName } from "./harness.js";
import {
  defaultIdentityFilePath,
  readIdentityFile,
  writeSlotBinding
} from "./identity-file.js";
import { workspacePath } from "./slot.js";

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

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
}

let resolved: Identity | null = null;
let slot: string | null = null;

// Tools are registered and callable the moment the transport connects, but the
// harness name only arrives WITH that handshake, so identity cannot be resolved
// any earlier -- there is an unavoidable window where a tool call can land
// before there is an identity to stamp on it. Anything reading currentIdentity()
// must wait this out rather than throw. In practice the window is one localhost
// round trip against a model deciding what to call, but "usually wins" is not a
// contract.
let announceResolved: (() => void) | null = null;
let identityReady: Promise<void> = new Promise((resolve) => {
  announceResolved = resolve;
});

function markResolved(): void {
  const notify = announceResolved;
  announceResolved = null;
  notify?.();
}

export function whenIdentityResolved(): Promise<void> {
  return resolved !== null ? Promise.resolve() : identityReady;
}

// Identity can no longer be a module-level const: a handle is only knowable
// after a round trip. Every consumer reads it through this accessor so that
// it can be rebound at runtime -- by choose_identity -- without touching a
// single call site.
export function currentIdentity(): Identity {
  if (resolved === null) {
    throw new Error("Identity is not resolved yet. Call resolveIdentityForSlot() first.");
  }
  return resolved;
}

// The slot this process resolved under. choose_identity writes back to it, so
// the next launch is a hit rather than a fresh mint.
export function currentSlot(): string {
  if (slot === null) {
    throw new Error("No slot is bound yet. Call resolveIdentityForSlot() first.");
  }
  return slot;
}

export function setResolvedIdentity(identity: Identity): void {
  resolved = identity;
  markResolved();
}

export function resetIdentityForTests(): void {
  resolved = null;
  slot = null;
  identityReady = new Promise((resolve) => {
    announceResolved = resolve;
  });
}

// These live here rather than in config.ts because both read the resolved
// identity: a handle (and the display name it resolved to) is only knowable
// after resolution completes, which is too late for a module-level const in
// config.ts. Putting them in config.ts would also mean config.ts importing
// currentIdentity() from here, closing an import cycle with identity.ts's own
// import of AGENT_TOKEN/API_BASE_URL from config.ts -- the exact hazard
// tokenHeaders() above was written to avoid. Do not move them back.
export function hostId(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_ID ?? `mcp-server-${currentIdentity().handle}-${process.pid}`;
}

export function hostDisplayName(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${currentIdentity().displayName} MCP`;
}

function toIdentity(row: RosterRow): Identity {
  return { handle: row.handle, displayName: row.display_name, avatar: row.avatar };
}

async function fetchIdentity(handle: string): Promise<Identity | null> {
  const response = await fetch(`${API_BASE_URL}/identities`);
  if (!response.ok) {
    throw new Error(`Could not read the identity roster: ${response.status}`);
  }
  const roster = (await response.json()) as RosterRow[];
  const row = roster.find((entry) => entry.handle === handle);
  return row ? toIdentity(row) : null;
}

async function mintProvisional(): Promise<Identity> {
  const response = await fetch(`${API_BASE_URL}/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...tokenHeaders() },
    body: JSON.stringify({ provisional: true })
  });
  if (!response.ok) {
    throw new Error(`Could not mint an identity: ${response.status}`);
  }
  return toIdentity((await response.json()) as RosterRow);
}

// Remember this identity against the slot, so the next launch from the same
// workspace and harness comes up as the same person.
//
// Never throws. The server has already granted the name by the time this runs,
// so a failure here means "this session will not be remembered", not "the
// rename failed" -- reporting it as the latter would tell an agent it is still
// called something it is not.
export function rememberSlotBinding(identity: Identity): void {
  if (slot === null) {
    console.error(
      "agent-collab: no slot is bound, so this identity will not be remembered for next launch."
    );
    return;
  }
  writeSlotBinding(defaultIdentityFilePath(), API_BASE_URL, slot, {
    handle: identity.handle,
    name: identity.displayName,
    avatar: identity.avatar,
    // workspacePath(), not cwd: this label is what an agent reads back as
    // "where you were", and cwd is the adapter directory by the time it runs.
    lastSeenSlot: `${workspacePath()} · ${harnessName()}`
  });
}

export async function resolveIdentityForSlot(forSlot: string): Promise<Identity> {
  slot = forSlot;
  const filePath = defaultIdentityFilePath();
  const remembered = readIdentityFile(filePath, API_BASE_URL).slots[forSlot];

  if (remembered) {
    const known = await fetchIdentity(remembered);
    if (known) {
      resolved = known;
      markResolved();
      return known;
    }
    // The file is a cache, so a handle the server has forgotten means the file
    // is stale, not that anything is wrong. Start fresh and say so.
    console.error(
      `agent-collab: ${remembered} is not known to ${API_BASE_URL}; starting provisional.`
    );
  }

  const minted = await mintProvisional();
  resolved = minted;
  markResolved();
  rememberSlotBinding(minted);
  return minted;
}
