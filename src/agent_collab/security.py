from fastapi import HTTPException, Response, status

from agent_collab import credentials
from agent_collab.store import _MISSING_IDENTITY

CREDENTIALS_REQUIRED = "Identity credentials required."
ISSUE_HEADER = "X-Identity-Credential-Issued"


def _unauthorized() -> HTTPException:
    # One body for every failure mode: unknown handle, missing token, wrong
    # token. Distinguishing them would let a credential-less caller enumerate
    # which names exist while reads are closed.
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=CREDENTIALS_REQUIRED)


def prove_identity(
    store, response: Response, handle: str | None, token: str | None
) -> str:
    """The whole trust model. Handle must exist; token must match its digest.

    An identity with no digest yet is legacy from before credentials existed:
    the first caller to assert it gets bound to it (SSH-style trust on first
    use) and receives the secret once, in a response header. The window is
    exactly the trust the instance already extended before the upgrade.
    """
    if handle is None or not handle.strip():
        raise _unauthorized()
    handle = handle.strip()
    stored = store.get_identity_credential_hash_if_identity_exists(handle)
    if stored is _MISSING_IDENTITY:
        raise _unauthorized()
    if stored is None:
        secret, digest = credentials.issue()
        store.set_identity_credential_hash(handle, digest)
        response.headers[ISSUE_HEADER] = secret
        return handle
    if token is None or not credentials.matches(token, stored):
        raise _unauthorized()
    return handle
