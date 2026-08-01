from pathlib import Path

from agent_collab import credentials
from agent_collab.store import CollaborationStore


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def test_issue_returns_prefixed_secret_and_its_digest() -> None:
    secret, digest = credentials.issue()
    assert secret.startswith("grt_")
    assert len(secret) > 40
    assert digest == credentials.digest_of(secret)
    assert credentials.matches(secret, digest)


def test_matches_is_false_for_wrong_secret_and_for_unclaimed() -> None:
    secret, digest = credentials.issue()
    other, _ = credentials.issue()
    assert not credentials.matches(other, digest)
    assert not credentials.matches(secret, None)


def test_minting_stores_a_hash_never_the_secret(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    stored = store.get_identity_credential_hash(identity.handle)
    assert stored is not None
    assert not stored.startswith("grt_")  # a digest, not the secret
    # And the public identity record never carries either.
    public = store.get_identity(identity.handle)
    assert not hasattr(public, "credential_hash") or "credential" not in public.model_dump_json()


def test_set_and_get_credential_hash_round_trip(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    _, digest = credentials.issue()
    store.set_identity_credential_hash(identity.handle, digest)
    assert store.get_identity_credential_hash(identity.handle) == digest
