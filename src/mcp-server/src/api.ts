import { API_BASE_URL } from "./config.js";
import { acceptIssuedCredential, currentCredential, currentIdentity, invalidateCredential } from "./identity.js";

export function authHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Identity-Handle": currentIdentity().handle
  };
  const credential = currentCredential();
  if (credential) {
    headers["X-Identity-Token"] = credential;
  }
  return headers;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  // Captured before the request goes out: this is what decides whether the
  // 401 handling below is "a credentialed request was refused" (invalidate)
  // versus "an anonymous request 401'd" (nothing held, nothing to clear).
  // Every call site in this codebase that sends a credential does so via
  // authHeaders(), so this mirrors what actually went out on the wire.
  const hadCredential = currentCredential() !== null;
  const response = await fetch(`${API_BASE_URL}${path}`, init);

  // The one-time issue header can ride any response, success or failure --
  // first-use claim, for instance, can fire on the same call that goes on to
  // fail for an unrelated reason. Capture it unconditionally.
  const issued = response.headers?.get?.("X-Identity-Credential-Issued");
  if (issued) {
    acceptIssuedCredential(issued);
  }

  if (response.status === 401 && hadCredential) {
    // A credentialed request was refused: the secret this process is holding
    // no longer proves this handle (dead, or adopted out from under it). See
    // invalidateCredential's doc comment. This call still fails below --
    // recovery is "next launch resolves fresh," not a transparent retry.
    //
    // Treating 401 as definitive -- "this credential is dead, discard it" --
    // is safe because the server's own contract makes it definitive: 401 is
    // reserved for genuine credential mismatch (unknown handle or a token
    // that does not match the stored hash), while transient failures
    // (timeouts, 5xx, connection errors) surface as something other than
    // 401. A spurious 401 that discards a still-valid credential is not a
    // failure mode this server produces.
    invalidateCredential();
  }

  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}
