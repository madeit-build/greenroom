export const IDENTITY_HANDLE_KEY = "agent-collab:identityHandle";
export const IDENTITY_CREDENTIAL_KEY = "agent-collab:identityCredential";

// The browser's own identity: a handle it can prove (credential non-null),
// or a handle from before credentials existed that hasn't proven itself yet
// (credential null -- see readStoredIdentity's doc comment). WelcomeScreen's
// mint response and App.tsx's boot decision both carry this shape.
export interface Identity {
  handle: string;
  credential: string | null;
}

// Optimistic, cache-only resolution -- no network round trip, no
// verify-by-read. `GET /identities` used to be how a stored handle was
// checked against the server before being trusted; that read now closes
// behind proof the same as every other GET, so it cannot be used to verify a
// handle this browser doesn't have proof for yet. There is no read left that
// can do that job, so this stops trying: it trusts a stored handle at face
// value and lets the first real authenticated-shaped request be what proves
// it (mirrors the mcp-server adapter's resolveIdentityForSlot,
// src/mcp-server/src/identity.ts).
//
//   - Stored handle + stored credential: returned as-is. The next request
//     that presents them is the actual proof; a 401 means the credential is
//     dead (wrong, or adopted out from under it) and client.ts's
//     onUnauthorized handler clears both keys.
//   - Stored handle, no stored credential: a legacy identity from before
//     credentials existed. Returned with credential: null -- entering the
//     app optimistically -- and the first authenticated-shaped request trips
//     the server's first-use claim; client.ts's onCredentialIssued handler
//     persists the secret it hands back via storeCredential below.
//   - Neither stored: null. App.tsx's cold-open gate renders <WelcomeScreen>
//     in this case; there is no identity to enter with until one is minted.
export function readStoredIdentity(): Identity | null {
  const handle = window.localStorage.getItem(IDENTITY_HANDLE_KEY);
  if (!handle) return null;
  return { handle, credential: window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY) };
}

// WelcomeScreen calls this once, right after a successful mint.
export function storeIdentity(identity: Identity): void {
  window.localStorage.setItem(IDENTITY_HANDLE_KEY, identity.handle);
  if (identity.credential) {
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, identity.credential);
  } else {
    window.localStorage.removeItem(IDENTITY_CREDENTIAL_KEY);
  }
}

// The identity layer's onCredentialIssued handler calls this: the handle is
// already stored (it had to be, to have made the request that triggered
// first-use claim), only the credential is new.
export function storeCredential(credential: string): void {
  window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, credential);
}

// The identity layer's onUnauthorized handler calls this: a credentialed
// request 401ed, so neither key can be trusted going forward. Clearing both
// (not just the credential) drops the browser back to the welcome screen --
// re-entering under the same dead handle with no credential would just 401
// again on the first write, since this is not the first-use-claim case (the
// handle is claimed; it just isn't claimed by this browser's secret).
export function clearStoredIdentity(): void {
  window.localStorage.removeItem(IDENTITY_HANDLE_KEY);
  window.localStorage.removeItem(IDENTITY_CREDENTIAL_KEY);
}
