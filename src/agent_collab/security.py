from fastapi import HTTPException, Request, status

from agent_collab import credentials
from agent_collab.store import CollaborationStoreProtocol, _MISSING_IDENTITY

CREDENTIALS_REQUIRED = "Identity credentials required."
ISSUE_HEADER = "X-Identity-Credential-Issued"

# WS /ws auth sentinel. A token in a query string leaks into access/proxy
# logs, and "browsers can't set WS headers" is false -- they set the
# subprotocol list via `new WebSocket(url, protocols)`, which arrives on the
# server as the Sec-WebSocket-Protocol header. This value is never a secret
# itself; it is the fixed first element that lets the server tell "no auth
# offered" apart from "a token was offered" without guessing, and it is
# echoed back via `websocket.accept(subprotocol=...)` so the browser's
# `new WebSocket()` call resolves instead of failing the handshake (a client
# that offers subprotocols and gets none back is rejected by the WebSocket
# spec). The handle travels as an ordinary `?handle=` query param instead --
# it is not a secret, only the token must stay out of logs.
WS_AUTH_SUBPROTOCOL = "greenroom.auth.v1"


def _unauthorized() -> HTTPException:
    # One body for every failure mode: unknown handle, missing token, wrong
    # token. Distinguishing them would let a credential-less caller enumerate
    # which names exist while reads are closed.
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=CREDENTIALS_REQUIRED)


def prove_identity(
    store: CollaborationStoreProtocol, request: Request, handle: str | None, token: str | None
) -> str:
    """The whole trust model. Handle must exist; token must match its digest.

    An identity with no digest yet is legacy from before credentials existed:
    the first caller to assert it gets bound to it (SSH-style trust on first
    use) and receives the secret once, in a response header. The window is
    exactly the trust the instance already extended before the upgrade.

    The claim itself is an atomic `UPDATE ... WHERE credential_hash IS NULL`
    (`claim_identity_credential`), not a SELECT-then-UPDATE: two concurrent
    first-use requests can both observe `stored is None`, but only one of them
    can win the UPDATE. The loser re-reads the (now-claimed) digest and falls
    through to ordinary token verification, which -- holding no token of its
    own -- is the uniform 401. First writer wins; the second recovers via
    adoption, per spec.

    The issued secret is not written to `request`/`response` headers here.
    FastAPI discards a dependency's `Response` mutations when the route it
    guards later raises (a 404, a 422, whatever) -- which would lock an
    identity to a secret its caller was never actually handed. Instead the
    secret is stashed on `request.state.issued_credential`, and a middleware
    (`main.py`) attaches it to whatever response the request ultimately
    produces, success or error.
    """
    if handle is None or not handle.strip():
        raise _unauthorized()
    handle = handle.strip()
    stored = store.get_identity_credential_hash_if_identity_exists(handle)
    if stored is _MISSING_IDENTITY:
        raise _unauthorized()
    if stored is None:
        secret, digest = credentials.issue()
        if store.claim_identity_credential(handle, digest):
            request.state.issued_credential = secret
            return handle
        # Lost the race to another concurrent first-use claim. Re-read what
        # the winner just wrote and fall through to normal verification.
        stored = store.get_identity_credential_hash(handle)
    if token is None or not credentials.matches(token, stored):
        raise _unauthorized()
    return handle


def identity_is_proven_and_claimed(
    store: CollaborationStoreProtocol, handle: str | None, token: str | None
) -> bool:
    """The same handle+token verification as `prove_identity`, minus the
    side effects that don't belong on a socket.

    `WS /ws` cannot receive a claim-on-first-use secret -- there is no
    response header on a WebSocket handshake to carry it, so binding an
    unclaimed identity here would mint a secret nobody could ever retrieve,
    permanently locking that handle out. An unclaimed identity is therefore
    always refused over this path; it must be claimed first over HTTP.
    Bool, not an exception, because `WS /ws` can't raise `HTTPException` --
    the caller closes the socket itself.
    """
    if handle is None or not handle.strip():
        return False
    stored = store.get_identity_credential_hash_if_identity_exists(handle.strip())
    if stored is _MISSING_IDENTITY or stored is None:
        return False
    return token is not None and credentials.matches(token, stored)
