from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab import credentials
from agent_collab.main import app
from agent_collab.models import HostHeartbeatRequest, PresenceHeartbeatRequest
from agent_collab.store import CollaborationStore, IdentityIsLiveError
from tests.conftest import auth_headers_for, mint_with_secret


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


def heartbeat(store: CollaborationStore, handle: str, host_id: str = "h1") -> None:
    store.heartbeat_host_registration(
        agent_handle=handle,
        request=HostHeartbeatRequest(
            host_id=host_id, host_type="mcp-stdio", capabilities=["notify"]
        ),
    )


def test_a_dormant_identity_can_be_adopted(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren", avatar="🪡")
    caller = store.mint_identity(provisional=True)

    adopted = store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert adopted.handle == wren.handle
    assert adopted.display_name == "wren"


def test_a_pristine_provisional_identity_is_discarded_on_adoption(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)

    store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert store.get_identity(caller.handle) is None


def test_discarding_a_provisional_identity_leaves_no_orphan_routing_rows(
    tmp_path: Path,
) -> None:
    """Nothing in the schema references `identities`, so deleting the row
    cascades nothing. The real startup sequence mints a provisional identity and
    then immediately heartbeats a host under it, so by the time adoption
    discards it there is always an agent_hosts row to strand -- one that would
    surface in the UI as a host whose display name cannot be resolved."""
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    heartbeat(store, caller.handle)
    store.heartbeat_presence(
        agent_handle=caller.handle,
        request=PresenceHeartbeatRequest(client_type="mcp"),
    )

    store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    with store._connect() as connection:
        for table in (
            "agent_attention",
            "agent_deliveries",
            "agent_hosts",
            "presence",
            "thread_read_cursors",
        ):
            leftover = connection.execute(
                f"SELECT COUNT(*) FROM {table} WHERE agent_handle = ?", (caller.handle,)
            ).fetchone()[0]
            assert leftover == 0, f"{table} still holds rows for the discarded handle"


def test_a_provisional_identity_that_spoke_survives_adoption(tmp_path: Path) -> None:
    """messages.author_handle points at it, and history is not rewritten."""
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    caller_secret, caller_digest = credentials.issue()
    store.set_identity_credential_hash(caller.handle, caller_digest)
    caller_headers = auth_headers_for(caller.handle, caller_secret)

    thread = client.post(
        "/threads",
        json={"topic": "T", "summary": "S"},
        headers=caller_headers,
    ).json()
    posted = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "spoke once", "details": "d", "artifacts": []},
        headers=caller_headers,
    )
    assert posted.status_code == 200, posted.text

    store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert store.get_identity(caller.handle) is not None


def test_a_live_identity_cannot_be_adopted(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    heartbeat(store, wren.handle)

    with pytest.raises(IdentityIsLiveError):
        store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)


def test_a_dormant_identity_with_only_a_stale_host_can_be_adopted(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    heartbeat(store, wren.handle)

    adopted = store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=0)

    assert adopted.handle == wren.handle


def test_adopting_an_unknown_identity_raises(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    caller = store.mint_identity(provisional=True)

    with pytest.raises(LookupError):
        store.adopt_identity(
            "agt_0000000000000000", caller_handle=caller.handle, ttl_seconds=60
        )


def test_adopting_yourself_does_not_delete_you(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    caller = store.mint_identity(provisional=True)

    adopted = store.adopt_identity(caller.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert adopted.handle == caller.handle
    assert store.get_identity(caller.handle) is not None


def test_adoption_over_http_returns_the_adopted_identity(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren", avatar="🪡")
    _caller, caller_headers = mint_with_secret(store)

    response = client.post(
        f"/identities/{wren.handle}/adopt",
        headers=caller_headers,
    )

    assert response.status_code == 200
    assert response.json()["display_name"] == "wren"


def test_adopting_a_live_identity_is_a_conflict_over_http(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    store = main_module.store
    wren, wren_headers = mint_with_secret(store, display_name="wren")
    _caller, caller_headers = mint_with_secret(store)
    client.post(
        f"/identities/{wren.handle}/hosts/heartbeat",
        json={"host_id": "h1", "host_type": "mcp-stdio", "capabilities": ["notify"]},
        headers=wren_headers,
    )

    response = client.post(
        f"/identities/{wren.handle}/adopt",
        headers=caller_headers,
    )

    assert response.status_code == 409


def test_adopting_an_unknown_identity_is_a_404_over_http(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    _caller, caller_headers = mint_with_secret(main_module.store)

    response = client.post(
        "/identities/agt_0000000000000000/adopt",
        headers=caller_headers,
    )

    assert response.status_code == 404


def test_adoption_requires_a_minted_caller(tmp_path: Path) -> None:
    """resolve_identity_handle gates every other identity route; adopt must not
    be the one door an unproven handle can walk through. Unknown handle and
    missing/wrong credentials are indistinguishable: 401, same body."""
    client = build_client(tmp_path)
    wren = main_module.store.mint_identity(display_name="wren")

    response = client.post(
        f"/identities/{wren.handle}/adopt",
        headers={"X-Identity-Handle": "agt_9999999999999999"},
    )

    assert response.status_code == 401
