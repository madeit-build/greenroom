from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab import credentials
from agent_collab.main import app
from agent_collab.store import CollaborationStore
from tests.conftest import auth_headers_for, mint_with_secret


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
    # And the public identity record never carries either the secret or the
    # stored digest, under any field name.
    dumped = store.get_identity(identity.handle).model_dump_json()
    assert stored not in dumped and "grt_" not in dumped


def test_set_and_get_credential_hash_round_trip(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    _, digest = credentials.issue()
    store.set_identity_credential_hash(identity.handle, digest)
    assert store.get_identity_credential_hash(identity.handle) == digest


def test_a_write_with_the_right_secret_succeeds(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity, headers = mint_with_secret(store, display_name="wren")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            "/threads", json={"topic": "T", "summary": "S"}, headers=headers
        )
    assert response.status_code == 200


def test_wrong_secret_and_unknown_handle_are_indistinguishable(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity, headers = mint_with_secret(store, display_name="wren")
    bad_secret = dict(headers, **{"X-Identity-Token": "grt_wrong"})
    unknown = {"X-Identity-Handle": "agt_0000000000000000", "X-Identity-Token": "grt_wrong"}
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        r1 = client.post("/threads", json={"topic": "T", "summary": "S"}, headers=bad_secret)
        r2 = client.post("/threads", json={"topic": "T", "summary": "S"}, headers=unknown)
    assert r1.status_code == r2.status_code == 401
    assert r1.json() == r2.json()


def test_first_use_claims_an_unclaimed_identity_and_locks_it(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    # Legacy identity: minted, then hash cleared to simulate a pre-credential row.
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        first = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle},
        )
        assert first.status_code == 200
        issued = first.headers.get("X-Identity-Credential-Issued")
        assert issued and issued.startswith("grt_")
        # Locked now: the same credential-less request 401s.
        second = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle},
        )
        assert second.status_code == 401
        # And the issued secret works.
        third = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": issued},
        )
        assert third.status_code == 200


def test_reads_closed_by_default_open_under_anon_read(tmp_path: Path, monkeypatch) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        assert client.get("/threads").status_code == 401
        monkeypatch.setattr(main_module, "ANON_READ", True)
        assert client.get("/threads").status_code == 200
        # Eyes, never mouths:
        assert client.post(
            "/threads", json={"topic": "T", "summary": "S"}
        ).status_code == 401


def test_session_config_is_open_and_reports_anon_read(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.get("/session/config")
    assert response.status_code == 200
    assert response.json()["anon_read"] is False
