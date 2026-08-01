// `handle` is the opaque agt_ identity handle identity.ts resolves at boot
// (optimistically, from localStorage -- see readStoredIdentity); it is null
// only in the brief window before App.tsx's cold-open gate has decided
// anything. `credential` is the once-shown secret: null for a
// just-upgraded legacy identity that hasn't made its first authenticated
// request yet (see onCredentialIssued below), otherwise the proof every
// write and closed-by-default read needs.
export interface Identity { handle: string | null; credential: string | null; }

type CredentialIssuedListener = (credential: string) => void;
type UnauthorizedListener = () => void;

let credentialIssuedListener: CredentialIssuedListener | null = null;
let unauthorizedListener: UnauthorizedListener | null = null;

// The identity layer (state/workspace/context.tsx) registers exactly one of
// each here at mount, keeping this module itself free of any localStorage or
// React dependency -- it only knows "something happened, tell whoever
// registered." Passing `null` unregisters (used on unmount/in tests).
export function onCredentialIssued(listener: CredentialIssuedListener | null): void {
  credentialIssuedListener = listener;
}

export function onUnauthorized(listener: UnauthorizedListener | null): void {
  unauthorizedListener = listener;
}

export class ApiError extends Error {
  readonly status: number;
  // Structured details (the decided-thread 409 carries decision_message_id)
  // would be lost if only the message survived.
  readonly detail: unknown;

  constructor(message: string, status: number, detail: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

function errorMessage(detail: unknown, status: number): string {
  if (typeof detail === "string" && detail) return detail;
  if (detail && typeof detail === "object") {
    const { message } = detail as { message?: unknown };
    if (typeof message === "string" && message) return message;
  }
  return `Request failed: ${status}`;
}

export async function apiFetch<T>(
  path: string,
  init: (RequestInit & { identity?: Identity }) = {},
): Promise<T> {
  const { identity, headers, ...rest } = init;
  const merged = new Headers(headers);
  merged.set("Content-Type", "application/json");
  if (identity?.handle) merged.set("X-Identity-Handle", identity.handle);
  if (identity?.credential) merged.set("X-Identity-Token", identity.credential);

  // Read from the ACTUAL outgoing header, not identity?.credential's
  // truthiness -- that would only be a proxy for "did this call send a
  // token," true only by convention. Inspecting what was really sent is what
  // makes the 401 handling below correct regardless of any call site's
  // behavior (mirrors the mcp-server adapter's apiFetch, src/mcp-server/src/api.ts).
  const sentToken = merged.has("X-Identity-Token");

  const response = await fetch(path, { ...rest, headers: merged });

  // The one-time issue header can ride any response, success or failure --
  // first-use claim, for instance, can fire on the same call that goes on to
  // fail for an unrelated reason. Capture it unconditionally, before the
  // ok-check below.
  const issued = response.headers.get("X-Identity-Credential-Issued");
  if (issued) credentialIssuedListener?.(issued);

  if (response.status === 401 && sentToken) {
    // A credentialed request was refused: the secret this browser is holding
    // no longer proves this handle (dead, or adopted out from under it, or
    // this stored handle never existed at all). A 401 on a request that sent
    // no token is a different story entirely -- the only way that happens is
    // a credential-less read before this browser has ever minted anything --
    // and must not wipe a handle+credential pair that was never presented.
    unauthorizedListener?.();
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ApiError(errorMessage(payload.detail, response.status), response.status, payload.detail);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const queryKeys = {
  sessionConfig: () => ["session-config"] as const,
  threads: (f: { topic?: string; repo?: string; branch?: string }) => ["threads", f] as const,
  thread: (id: string) => ["thread", id] as const,
  presence: () => ["presence"] as const,
  identityRoster: () => ["identities", "roster"] as const,
  bridgeStatus: () => ["bridge", "status"] as const,
  bridgeConfig: (agent: string) => ["bridge", "config", agent] as const,
  bridgeEvents: (agent: string) => ["bridge", "events", agent] as const,
};
