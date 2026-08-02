"""Shared credential helpers. Every test that used to assert a bare
X-Identity-Handle now mints and holds -- that is the point of the feature."""

from agent_collab import credentials
from agent_collab.models import IdentityRecord
from agent_collab.store import CollaborationStore


def mint_with_secret(
    store: CollaborationStore, *, display_name: str | None = None, avatar: str | None = "X"
) -> tuple[IdentityRecord, dict[str, str]]:
    record = store.mint_identity(display_name=display_name, avatar=avatar)
    secret, digest = credentials.issue()
    store.set_identity_credential_hash(record.handle, digest)
    return record, auth_headers_for(record.handle, secret)


def auth_headers_for(handle: str, secret: str) -> dict[str, str]:
    return {"X-Identity-Handle": handle, "X-Identity-Token": secret}
