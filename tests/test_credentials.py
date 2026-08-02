import threading
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab import credentials
from agent_collab.main import app
from agent_collab.security import WS_AUTH_SUBPROTOCOL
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


# --- Review round 2: the claim path had two proven defects fixed together.
# (I2) a dependency's Response mutations are discarded when the route it
# guards later raises, so a first-use claim on a request that goes on to 404
# used to lock the identity to a secret its caller was never handed. (I3) the
# original claim was SELECT-then-UPDATE: two concurrent first-use requests
# could both observe "unclaimed" and both believe they won.


def test_concurrent_first_use_claims_have_exactly_one_winner(tmp_path: Path) -> None:
    """Reproduces the reviewer's barrier-synchronized race. claim_identity_credential's
    `UPDATE ... WHERE credential_hash IS NULL` is the fix: SQLite serializes the
    write, so exactly one of two simultaneous first-use requests can ever land
    its digest, no matter how tightly the two threads are synchronized."""
    store = build_store(tmp_path)
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]

    barrier = threading.Barrier(2)
    results: list = [None, None]

    def claim(index: int, client: TestClient) -> None:
        barrier.wait()
        results[index] = client.post(
            "/threads",
            json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle},
        )

    with patch.object(main_module, "store", store):
        client = TestClient(app)
        runners = [threading.Thread(target=claim, args=(i, client)) for i in range(2)]
        for runner in runners:
            runner.start()
        for runner in runners:
            runner.join()

    statuses = sorted(response.status_code for response in results)
    assert statuses == [200, 401], "exactly one caller should win the claim, the other 401s"

    winner = next(response for response in results if response.status_code == 200)
    issued = winner.headers.get("X-Identity-Credential-Issued")
    assert issued and issued.startswith("grt_")

    # One identity, one secret: the winner's issued credential keeps working.
    with patch.object(main_module, "store", store):
        follow_up = TestClient(app).post(
            "/threads",
            json={"topic": "T2", "summary": "S2"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": issued},
        )
    assert follow_up.status_code == 200


def test_first_use_still_delivers_the_secret_when_the_route_fails(tmp_path: Path) -> None:
    """A first-use claim that binds and then hits a 404 (or any other route
    failure) must still hand back the secret it just minted -- otherwise the
    identity is locked to a credential nobody was ever given. The
    attach_issued_credential middleware, not the dependency's Response, is
    what guarantees this."""
    store = build_store(tmp_path)
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        failed = client.post(
            f"/identities/{legacy.handle}/inbox/nonexistent-attention-id/ack",
            headers={"X-Identity-Handle": legacy.handle},
        )
        assert failed.status_code == 404
        issued = failed.headers.get("X-Identity-Credential-Issued")
        assert issued and issued.startswith("grt_")

        # The identity bound on the failed request; the secret it was handed
        # on that same failed request works on the next one.
        follow_up = client.post(
            "/threads",
            json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": issued},
        )
    assert follow_up.status_code == 200


def test_first_use_still_delivers_the_secret_when_the_route_crashes(tmp_path: Path) -> None:
    """Same failure class as the 404 case above, but a bare exception rather
    than an HTTPException. ExceptionMiddleware only converts HTTPException
    subclasses into responses; anything else propagates straight through
    `call_next` as a raised exception, not a response -- so the header
    middleware has nothing to attach to unless it catches. A route that binds
    an identity and then crashes with something unexpected (a
    sqlite3.OperationalError under write contention is a realistic trigger)
    must still deliver the secret it just minted."""
    store = build_store(tmp_path)
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]

    with patch.object(main_module, "store", store):
        client = TestClient(app)
        with patch.object(
            store, "create_thread", side_effect=RuntimeError("simulated crash after binding")
        ):
            crashed = client.post(
                "/threads",
                json={"topic": "T", "summary": "S"},
                headers={"X-Identity-Handle": legacy.handle},
            )
        assert crashed.status_code == 500
        issued = crashed.headers.get("X-Identity-Credential-Issued")
        assert issued and issued.startswith("grt_")

        # The crash happened after binding; the secret survives it.
        follow_up = client.post(
            "/threads",
            json={"topic": "T2", "summary": "S2"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": issued},
        )
    assert follow_up.status_code == 200


def test_first_use_ignores_a_caller_supplied_token(tmp_path: Path) -> None:
    """The server mints its own secret on first-use claim; a token the caller
    happened to send alongside an unclaimed handle is never trusted as the
    credential to bind."""
    store = build_store(tmp_path)
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            "/threads",
            json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": "grt_attacker_chosen"},
        )
    assert response.status_code == 200
    issued = response.headers.get("X-Identity-Credential-Issued")
    assert issued and issued.startswith("grt_")
    assert issued != "grt_attacker_chosen"
    stored = store.get_identity_credential_hash(legacy.handle)
    assert not credentials.matches("grt_attacker_chosen", stored)
    assert credentials.matches(issued, stored)


# --- C1: WS /ws streams full message bodies (summary, details, author), so
# it is a read and closes behind proof the same as every GET. No first-use
# claim over the socket -- there is no response header on a handshake to
# carry a minted secret back on, so an unclaimed identity is refused outright.


def test_ws_without_proof_is_refused_pre_accept(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        with pytest.raises(WebSocketDisconnect) as excinfo:
            with client.websocket_connect("/ws"):
                pass
    assert excinfo.value.code == 1008


def test_ws_refuses_an_unclaimed_identity_even_with_a_handle(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        with pytest.raises(WebSocketDisconnect) as excinfo:
            with client.websocket_connect(
                f"/ws?handle={legacy.handle}",
                subprotocols=[WS_AUTH_SUBPROTOCOL, "whatever"],
            ):
                pass
    assert excinfo.value.code == 1008


def test_ws_with_a_claimed_identitys_proof_connects(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    _identity, headers = mint_with_secret(store, display_name="dex")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        url = f"/ws?handle={headers['X-Identity-Handle']}"
        with client.websocket_connect(
            url, subprotocols=[WS_AUTH_SUBPROTOCOL, headers["X-Identity-Token"]]
        ) as websocket:
            websocket.send_text("ready")
            assert websocket.accepted_subprotocol == WS_AUTH_SUBPROTOCOL


def test_ws_a_wrong_token_in_the_subprotocol_is_refused_pre_accept(tmp_path: Path) -> None:
    # Same shape as the unclaimed case above, but this time the identity IS
    # claimed -- the offered token just doesn't match its stored digest.
    store = build_store(tmp_path)
    _identity, headers = mint_with_secret(store, display_name="dex")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        with pytest.raises(WebSocketDisconnect) as excinfo:
            with client.websocket_connect(
                f"/ws?handle={headers['X-Identity-Handle']}",
                subprotocols=[WS_AUTH_SUBPROTOCOL, "grt_wrong"],
            ):
                pass
    assert excinfo.value.code == 1008


def test_ws_stays_open_under_anon_read(tmp_path: Path, monkeypatch) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        monkeypatch.setattr(main_module, "ANON_READ", True)
        client = TestClient(app)
        with client.websocket_connect("/ws") as websocket:
            websocket.send_text("ready")
            # No subprotocol was offered, so none is echoed back.
            assert websocket.accepted_subprotocol is None


def test_ws_under_anon_read_echoes_the_sentinel_only_if_offered(tmp_path: Path, monkeypatch) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        monkeypatch.setattr(main_module, "ANON_READ", True)
        client = TestClient(app)
        # No token needed under ANON_READ; the sentinel alone is enough for
        # the browser's `new WebSocket()` call to resolve instead of having
        # its offered subprotocol list rejected outright.
        with client.websocket_connect("/ws", subprotocols=[WS_AUTH_SUBPROTOCOL]) as websocket:
            websocket.send_text("ready")
            assert websocket.accepted_subprotocol == WS_AUTH_SUBPROTOCOL


# --- Task 3: adoption is rotation. There is deliberately no separate
# rotation endpoint -- the dead workspace's secret dies the moment adoption
# succeeds, and the adopter walks away with a fresh one.


def test_adoption_rotates_the_credential(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    dormant, old_headers = mint_with_secret(store, display_name="dex")
    adopter, adopter_headers = mint_with_secret(store, display_name="newcomer")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/identities/{dormant.handle}/adopt", headers=adopter_headers
        )
        assert response.status_code == 200
        new_secret = response.json()["credential"]
        assert new_secret.startswith("grt_")
        # The dead workspace's key no longer opens the door.
        stale = client.post(
            "/threads", json={"topic": "T", "summary": "S"}, headers=old_headers
        )
        assert stale.status_code == 401
        # The adopter's new key does.
        fresh = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers=auth_headers_for(dormant.handle, new_secret),
        )
        assert fresh.status_code == 200
