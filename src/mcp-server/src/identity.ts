import { API_BASE_URL } from "./config.js";
import { harnessName } from "./harness.js";
import {
  clearSlotBinding,
  defaultIdentityFilePath,
  readCredential,
  readIdentityFile,
  writeCredential,
  writeSlotBinding,
  type StoredIdentity
} from "./identity-file.js";
import { workspacePath } from "./slot.js";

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
let credential: string | null = null;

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

// api.ts's authHeaders() reads this to decide whether to stamp
// X-Identity-Token at all: a request made before any credential exists (or
// after one was invalidated) must go out handle-only, not with a stale or
// empty token header.
export function currentCredential(): string | null {
  return credential;
}

// The one-time issue header (mint response body; first-use claim and
// adoption's response header) lands here. Held in memory immediately so the
// very next request already carries it, and persisted so the next launch
// does too. Persisting against resolved.handle rather than the slot: the
// credential map is keyed by handle, same as the file layer, and a credential
// can only be issued for whichever handle this process is currently proving
// itself as.
export function acceptIssuedCredential(secret: string): void {
  credential = secret;
  if (resolved === null) {
    // Should not happen in practice -- every call site that can receive this
    // header runs after resolution -- but a credential nobody can attribute
    // to a handle is safer held in memory only than guessed at.
    return;
  }
  writeCredential(defaultIdentityFilePath(), API_BASE_URL, resolved.handle, secret);
}

// Called when a request that carried a credential comes back 401. That only
// happens two ways: the handle is gone, or the handle is still alive but the
// hash on file no longer matches this secret -- which is exactly what
// adoption-elsewhere does (the row keeps the handle, the hash becomes the
// adopter's). Either way this process cannot prove itself as this handle
// anymore, and since the hash is no longer NULL a first-use claim cannot
// recover it either. The only way back is a fresh mint, so this clears the
// slot's memory entirely and lets the next resolveIdentityForSlot() start
// clean.
//
// Deliberately does not clear `resolved` or attempt an in-session re-mint:
// swapping the identity a running tool call is mid-flight against would be
// its own hazard. The session runs credential-less (every further
// authenticated call will 401 the same way) until the next launch resolves
// fresh. Never throws -- same posture as the file layer it calls into.
export function invalidateCredential(): void {
  credential = null;
  if (slot === null) {
    return;
  }
  try {
    clearSlotBinding(defaultIdentityFilePath(), API_BASE_URL, slot);
  } catch (error) {
    console.error(`agent-collab: could not clear the dead credential for slot ${slot}: ${error}`);
  }
  console.error(
    "agent-collab: this identity's credential was refused (likely adopted elsewhere); " +
      "it will not be reused. Restart to resolve a fresh identity."
  );
}

export function resetIdentityForTests(): void {
  resolved = null;
  slot = null;
  credential = null;
  identityReady = new Promise((resolve) => {
    announceResolved = resolve;
  });
}

// These live here rather than in config.ts because both read the resolved
// identity: a handle (and the display name it resolved to) is only knowable
// after resolution completes, which is too late for a module-level const in
// config.ts. Putting them in config.ts would also mean config.ts importing
// currentIdentity() from here, closing an import cycle with identity.ts's own
// import of API_BASE_URL from config.ts. Do not move them back.
export function hostId(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_ID ?? `mcp-server-${currentIdentity().handle}-${process.pid}`;
}

export function hostDisplayName(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${currentIdentity().displayName} MCP`;
}

function toIdentity(row: RosterRow): Identity {
  return { handle: row.handle, displayName: row.display_name, avatar: row.avatar };
}

// The cached roster row, not a server round trip: optimistic resolution reads
// the slot file only. See resolveIdentityForSlot for why a verify read is
// gone entirely.
function fromCachedRow(row: StoredIdentity): Identity {
  return { handle: row.handle, displayName: row.name, avatar: row.avatar };
}

interface MintResponse extends RosterRow {
  credential: string;
}

// Stays credential-less on purpose: minting is the one open write in the
// identity surface (an agent that has nothing yet cannot present a token for
// something that doesn't exist). What comes back now carries a credential the
// caller must persist.
async function mintProvisional(): Promise<{ identity: Identity; credential: string }> {
  const response = await fetch(`${API_BASE_URL}/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provisional: true })
  });
  if (!response.ok) {
    throw new Error(`Could not mint an identity: ${response.status}`);
  }
  const body = (await response.json()) as MintResponse;
  return { identity: toIdentity(body), credential: body.credential };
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

// This used to verify a slot-remembered handle by GETting /identities -- an
// anonymous read that closed-by-default reads now 401 before it can ever
// learn whether the handle itself was still good. There is no read left
// that can prove a handle without also holding a credential for it, so
// resolution no longer tries: it resolves optimistically from the file
// (roster cache for the display info, credential map for the secret, if
// any) and lets the first real authenticated request be what proves it.
//
//   - Remembered slot + a stored credential: resolved from the file, no
//     network call. The first request this process makes (typically the
//     startup heartbeat) carries the credential and is what actually proves
//     it; a 401 there means the credential is dead (see
//     invalidateCredential's doc comment for why) and this slot's memory is
//     cleared so the *next* resolveIdentityForSlot() -- i.e. the next launch
//     -- mints fresh instead of re-handing out the same dead pairing.
//   - Remembered slot, no stored credential (a legacy identity from before
//     this file gained a credentials map): resolved the same way, optimistic
//     and cache-only. The first authenticated-shaped request trips the
//     server's first-use claim, and apiFetch's header capture persists the
//     secret it hands back -- this process ends the launch with a
//     credential it started without.
//   - No slot memory at all: mint. The one open write left in the identity
//     surface; its response now carries a credential, persisted immediately
//     alongside the new binding.
export async function resolveIdentityForSlot(forSlot: string): Promise<Identity> {
  slot = forSlot;
  const filePath = defaultIdentityFilePath();
  const file = readIdentityFile(filePath, API_BASE_URL);
  const remembered = file.slots[forSlot];

  if (remembered) {
    const cachedRow = file.roster.find((entry) => entry.handle === remembered);
    if (cachedRow) {
      const identity = fromCachedRow(cachedRow);
      const storedCredential = readCredential(filePath, API_BASE_URL, remembered);
      resolved = identity;
      credential = storedCredential;
      markResolved();
      console.error(
        storedCredential
          ? `agent-collab: resuming ${identity.handle} from the slot file; the next request proves the stored credential.`
          : `agent-collab: resuming ${identity.handle} from the slot file with no stored credential; the next request will claim one.`
      );
      return identity;
    }
    // The file is a cache, and this slot's roster row is missing (a stale or
    // hand-edited file) -- there is nothing local to resolve optimistically
    // from, so start fresh rather than guessing at a display name.
    console.error(
      `agent-collab: ${remembered} is remembered for this slot but not cached locally; starting provisional.`
    );
  }

  const minted = await mintProvisional();
  resolved = minted.identity;
  credential = minted.credential;
  markResolved();
  writeCredential(filePath, API_BASE_URL, minted.identity.handle, minted.credential);
  rememberSlotBinding(minted.identity);
  return minted.identity;
}
