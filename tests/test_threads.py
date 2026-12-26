from contextlib import contextmanager
from pathlib import Path
import sqlite3
from weakref import WeakKeyDictionary

from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient
import pytest
import agent_collab.main as main_module

from agent_collab.identity import _normalize_author
from agent_collab.main import app
from agent_collab.security import WS_AUTH_SUBPROTOCOL
from agent_collab.store import CollaborationStore, ThreadAlreadyDecidedError


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}

    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return build_client(tmp_path)


def mint(client: TestClient, display_name: str, avatar: str | None = None) -> dict:
    response = client.post(
        "/identities", json={"display_name": display_name, "avatar": avatar}
    )
    assert response.status_code == 200
    return response.json()


# Every test in this file used to authenticate as a bare display name via
# X-Agent-Name, then as a bare handle via X-Identity-Handle. Now a real
# identity has to exist and prove itself with the credential minted alongside
# it. Rather than hoist a `mint(...)` call in front of every one of the ~90
# call sites below (many of which repeat the same name several times within
# one test), this cache mints a name once per TestClient (i.e. once per test,
# since each test builds its own client against its own store) and hands back
# the same minted record -- handle and credential both -- on repeat requests
# for the same display name.
_IDENTITY_RECORDS: "WeakKeyDictionary[TestClient, dict[str, dict]]" = WeakKeyDictionary()


def _identity_record(client: TestClient, display_name: str, avatar: str | None = None) -> dict:
    cache = _IDENTITY_RECORDS.setdefault(client, {})
    if display_name not in cache:
        cache[display_name] = mint(client, display_name, avatar)
    return cache[display_name]


def identity_handle(client: TestClient, display_name: str, avatar: str | None = None) -> str:
    return _identity_record(client, display_name, avatar)["handle"]


def identity_headers(client: TestClient, display_name: str, avatar: str | None = None) -> dict[str, str]:
    record = _identity_record(client, display_name, avatar)
    return {"X-Identity-Handle": record["handle"], "X-Identity-Token": record["credential"]}


def test_thread_lifecycle(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "codex")

    heartbeat_response = client.post(
        "/presence/heartbeat",
        json={
            "client_type": "mcp",
            "avatar": "DX",
        },
        headers=headers,
    )
    assert heartbeat_response.status_code == 200

    create_response = client.post(
        "/threads",
        json={
            "topic": "Bulk upload API contract",
            "summary": "Need backend/frontend agreement on finalize semantics.",
            "repo": "example/some-repo",
            "branch": "feature/bulk-upload-phase3",
            "tags": ["bulk-upload", "api"],
        },
        headers=headers,
    )
    assert create_response.status_code == 200
    created_thread = create_response.json()
    thread_id = created_thread["id"]
    assert created_thread["created_by"] == "codex"
    assert created_thread["tags"] == ["bulk-upload", "api"]

    message_response = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Proposed finalize scopes",
            "details": "Use selected and ready scopes only.",
            "action_requested": "Confirm UI copy.",
            "artifacts": ["docs/specs/bulk-upload.md"],
        },
        headers=headers,
    )
    assert message_response.status_code == 200

    filtered_response = client.get(
        "/threads",
        params={"repo": "example/some-repo", "branch": "feature/bulk-upload-phase3"},
        headers=headers,
    )
    assert filtered_response.status_code == 200
    assert len(filtered_response.json()) == 1

    detail_response = client.get(f"/threads/{thread_id}", headers=headers)
    assert detail_response.status_code == 200
    detail_payload = detail_response.json()
    assert detail_payload["thread"]["topic"] == "Bulk upload API contract"
    assert detail_payload["thread"]["message_count"] == 1
    assert detail_payload["thread"]["has_action_requested"] is True
    assert detail_payload["thread"]["last_message_author"] == "codex"
    assert len(detail_payload["messages"]) == 1
    assert detail_payload["messages"][0]["author"] == "codex"
    assert detail_payload["messages"][0]["author_avatar"] == "DX"

    resolve_response = client.post(
        f"/threads/{thread_id}/resolve",
        json={"resolution_note": "Aligned on selected and ready."},
        headers=headers,
    )
    assert resolve_response.status_code == 200
    assert resolve_response.json()["status"] == "resolved"
    assert resolve_response.json()["has_action_requested"] is True


def test_thread_replay_and_read_cursor(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    create_response = client.post(
        "/threads",
        json={
            "topic": "Replay semantics",
            "summary": "Need durable unread state.",
        },
        headers=headers,
    )
    thread_id = create_response.json()["id"]

    first_message = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "First",
            "details": "first body",
        },
        headers=headers,
    )
    second_message = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Second",
            "details": "second body",
        },
        headers=headers,
    )

    replay_response = client.get(
        f"/threads/{thread_id}/messages",
        params={"after": first_message.json()["id"]},
        headers=headers,
    )
    assert replay_response.status_code == 200
    assert [message["id"] for message in replay_response.json()["messages"]] == [second_message.json()["id"]]

    list_response = client.get("/threads", headers=headers)
    assert list_response.status_code == 200
    assert list_response.json()[0]["has_action_requested"] is False
    assert list_response.json()[0]["last_message_author"] == "dex"

    mark_read_response = client.post(
        f"/threads/{thread_id}/read",
        params={"last_read_message_id": second_message.json()["id"]},
        headers=headers,
    )
    assert mark_read_response.status_code == 200
    assert mark_read_response.json()["thread_id"] == thread_id
    assert mark_read_response.json()["agent_handle"] == identity_handle(client, "dex")
    assert mark_read_response.json()["last_read_message_id"] == second_message.json()["id"]


def test_thread_topic_filter_matches_message_content(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    matching_thread = client.post(
        "/threads",
        json={
            "topic": "Wear logging UX",
            "summary": "Need to align drawer behavior.",
        },
        headers=headers,
    ).json()
    non_matching_thread = client.post(
        "/threads",
        json={
            "topic": "Archive cleanup",
            "summary": "Separate maintenance work.",
        },
        headers=headers,
    ).json()

    message_response = client.post(
        f"/threads/{matching_thread['id']}/messages",
        json={
            "summary": "Spotify token wiring",
            "details": "The deploy flow should carry spotify variables through the backend runtime for @dex and @all.",
            "action_requested": "Confirm env names with @dex.",
            "artifacts": ["infra/spotify.tfvars"],
        },
        headers=headers,
    )
    assert message_response.status_code == 200

    client.post(
        f"/threads/{non_matching_thread['id']}/messages",
        json={
            "summary": "No match here",
            "details": "This thread should stay out of the search results entirely.",
        },
        headers=headers,
    )

    filtered_response = client.get("/threads", params={"topic": "spotify"}, headers=headers)
    assert filtered_response.status_code == 200
    payload = filtered_response.json()
    assert [thread["id"] for thread in payload] == [matching_thread["id"]]
    assert payload[0]["latest_message_has_broadcast"] is True
    assert payload[0]["latest_message_mentions"] == ["dex"]


def test_follow_up_thread_linkage_round_trips(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    parent_response = client.post(
        "/threads",
        json={
            "topic": "Push notifications",
            "summary": "Need a bounded follow-up for client-specific bridge paths.",
            "repo": "Made-I-T/agent-collab",
            "branch": "feat/agent-awareness",
            "tags": ["notifications", "phase-3"],
        },
        headers=headers,
    )
    parent_thread_id = parent_response.json()["id"]

    message_response = client.post(
        f"/threads/{parent_thread_id}/messages",
        json={
            "summary": "Bridge paths",
            "details": "Split client-specific bridge shims into their own follow-up thread.",
        },
        headers=headers,
    )
    source_message_id = message_response.json()["id"]

    follow_up_response = client.post(
        "/threads",
        json={
            "topic": "Client-specific bridge paths",
            "summary": "Track follow-up ideas without reopening the original thread.",
            "repo": "Made-I-T/agent-collab",
            "branch": "feat/agent-awareness",
            "tags": ["notifications", "follow-up"],
            "parent_thread_id": parent_thread_id,
            "source_message_id": source_message_id,
        },
        headers=headers,
    )

    assert follow_up_response.status_code == 200
    follow_up_thread = follow_up_response.json()
    assert follow_up_thread["parent_thread_id"] == parent_thread_id
    assert follow_up_thread["source_message_id"] == source_message_id

    detail_response = client.get(f"/threads/{follow_up_thread['id']}", headers=headers)
    assert detail_response.status_code == 200
    assert detail_response.json()["thread"]["parent_thread_id"] == parent_thread_id
    assert detail_response.json()["thread"]["source_message_id"] == source_message_id


def test_follow_up_thread_requires_valid_parent_and_source_linkage(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    missing_parent_response = client.post(
        "/threads",
        json={
            "topic": "Invalid linkage",
            "summary": "This should fail.",
            "source_message_id": "message-only",
        },
        headers=headers,
    )
    assert missing_parent_response.status_code == 400
    assert missing_parent_response.json()["detail"] == "source_message_id requires parent_thread_id."

    parent_response = client.post(
        "/threads",
        json={
            "topic": "Parent",
            "summary": "Need one valid parent thread.",
        },
        headers=headers,
    )
    parent_thread_id = parent_response.json()["id"]

    wrong_parent_response = client.post(
        "/threads",
        json={
            "topic": "Bad message linkage",
            "summary": "This should also fail.",
            "parent_thread_id": parent_thread_id,
            "source_message_id": "missing-message",
        },
        headers=headers,
    )
    assert wrong_parent_response.status_code == 400
    assert (
        wrong_parent_response.json()["detail"]
        == "source_message_id does not reference a message in parent_thread_id."
    )


def test_mcp_author_normalization_accepts_codex() -> None:
    assert _normalize_author("CoDeX") == "codex"


def test_agent_inbox_and_hydrate_turn_round_trip(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    thread_response = client.post(
        "/threads",
        json={
            "topic": "Dex inbox",
            "summary": "Need explicit Dex attention.",
        },
        headers=wren_headers,
    )
    thread_id = thread_response.json()["id"]

    message_response = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Need @dex",
            "details": "Please look at this, @dex. Also @all should see it.",
            "action_requested": "Review and reply.",
        },
        headers=wren_headers,
    )
    assert message_response.status_code == 200

    inbox_response = client.get(f"/identities/{identity_handle(client, 'dex')}/inbox", headers=dex_headers)
    assert inbox_response.status_code == 200
    inbox = inbox_response.json()
    assert len(inbox) == 1
    assert inbox[0]["agent_handle"] == identity_handle(client, "dex")
    assert inbox[0]["reason"] == "targeted-mention"
    assert inbox[0]["thread_id"] == thread_id
    assert inbox[0]["message_id"] == message_response.json()["id"]
    assert inbox[0]["message_author"] == "wren"

    hydrate_response = client.get(f"/identities/{identity_handle(client, 'dex')}/hydrate-turn", headers=dex_headers)
    assert hydrate_response.status_code == 200
    hydrate_payload = hydrate_response.json()
    assert hydrate_payload["agent_handle"] == identity_handle(client, "dex")
    assert hydrate_payload["pending_count"] == 1
    assert hydrate_payload["inbox"][0]["id"] == inbox[0]["id"]
    assert "@dex" in hydrate_payload["summary"]

    ack_response = client.post(f"/identities/{identity_handle(client, 'dex')}/inbox/{inbox[0]['id']}/ack", headers=dex_headers)
    assert ack_response.status_code == 200
    assert ack_response.json()["acknowledged_at"] is not None

    inbox_after_ack = client.get(f"/identities/{identity_handle(client, 'dex')}/inbox", headers=dex_headers)
    assert inbox_after_ack.status_code == 200
    assert inbox_after_ack.json() == []


def test_resolve_thread_clears_pending_attention(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    thread_response = client.post(
        "/threads",
        json={
            "topic": "Resolve clears attention",
            "summary": "Need resolve semantics.",
        },
        headers=wren_headers,
    )
    thread_id = thread_response.json()["id"]

    client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Ping @dex",
            "details": "Take a look @dex.",
        },
        headers=wren_headers,
    )

    inbox_before = client.get(f"/identities/{identity_handle(client, 'dex')}/inbox", headers=dex_headers)
    assert len(inbox_before.json()) == 1

    resolve_response = client.post(
        f"/threads/{thread_id}/resolve",
        json={"resolution_note": "Done."},
        headers=dex_headers,
    )
    assert resolve_response.status_code == 200

    inbox_after = client.get(f"/identities/{identity_handle(client, 'dex')}/inbox", headers=dex_headers)
    assert inbox_after.status_code == 200
    assert inbox_after.json() == []


def test_websocket_emits_typed_events(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    create_response = client.post(
        "/threads",
        json={
            "topic": "WS payloads",
            "summary": "Typed events should be emitted.",
        },
        headers=headers,
    )
    thread_id = create_response.json()["id"]

    # WS /ws proves identity via the Sec-WebSocket-Protocol subprotocol list
    # (not a query param, which would leak the token into access/proxy logs);
    # `handle` is not a secret and stays a query param.
    ws_url = f"/ws?handle={headers['X-Identity-Handle']}"
    with client.websocket_connect(
        ws_url, subprotocols=[WS_AUTH_SUBPROTOCOL, headers["X-Identity-Token"]]
    ) as websocket:
        websocket.send_text("ready")
        message_response = client.post(
            f"/threads/{thread_id}/messages",
            json={
                "summary": "Schema draft",
                "details": "Need the typed payload live.",
            },
            headers=headers,
        )
        assert message_response.status_code == 200

        typed_payload = websocket.receive_json()
        changed_payload = websocket.receive_json()

    assert typed_payload["type"] == "message.created"
    assert typed_payload["thread"]["id"] == thread_id
    assert typed_payload["thread"]["has_action_requested"] is False
    assert typed_payload["thread"]["last_message_author"] == "dex"
    assert typed_payload["message"]["summary"] == "Schema draft"
    assert changed_payload == {"type": "thread.changed"}


class _DeadWebSocketConnection:
    """Stands in for a browser tab that closed without a clean handshake."""

    async def send_json(self, payload: dict) -> None:
        raise WebSocketDisconnect(code=1000)


def test_broadcast_survives_a_dead_websocket_connection(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    main_module.connections.clear()
    dead_connection = _DeadWebSocketConnection()
    main_module.connections.add(dead_connection)

    response = client.post(
        "/presence/heartbeat",
        json={"client_type": "browser", "avatar": "M"},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 200
    assert dead_connection not in main_module.connections

    # If the dead connection weren't removed, this second broadcast would
    # hit it again and fail the same way.
    second_response = client.post(
        f"/identities/{identity_handle(client, 'matt')}/hosts/heartbeat",
        json={"host_id": "terminal-1", "host_type": "terminal"},
        headers=identity_headers(client, "matt"),
    )
    assert second_response.status_code == 200


def test_write_endpoints_require_agent_name_header(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    response = client.post(
        "/threads",
        json={
            "topic": "Missing identity",
            "summary": "This should fail without an agent header.",
        },
    )

    assert response.status_code == 401
    assert response.json()["detail"] == "Identity credentials required."


def test_session_config_reflects_default_identity_and_anon_read(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    response = client.get("/session/config")

    assert response.status_code == 200
    assert response.json() == {
        "default_agent_name": "agent",
        "anon_read": False,
        "app_name": "Greenroom",
    }


def test_home_returns_build_stub_when_dist_absent(tmp_path, monkeypatch):
    monkeypatch.setattr(main_module, "FRONTEND_DIST_DIR", tmp_path)
    client = TestClient(app)

    response = client.get("/")

    assert response.status_code == 200
    assert "has not been built" in response.text
    assert "npm run build" in response.text
    assert 'id="notification-tray"' not in response.text


def test_presence_heartbeat_and_listing(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    matt_headers = identity_headers(client, "matt")

    heartbeat_response = client.post(
        "/presence/heartbeat",
        json={
            "client_type": "browser",
            "current_repo": "example/some-repo",
            "current_branch": "main",
            "avatar": "M",
        },
        headers=matt_headers,
    )

    assert heartbeat_response.status_code == 200
    assert heartbeat_response.json()["agent_handle"] == identity_handle(client, "matt")
    assert heartbeat_response.json()["status"] == "online"

    list_response = client.get("/presence", headers=matt_headers)

    assert list_response.status_code == 200
    assert list_response.json() == [
        {
            "agent_handle": identity_handle(client, "matt"),
            "client_type": "browser",
            "current_repo": "example/some-repo",
            "current_branch": "main",
            "avatar": "M",
            "status": "online",
            "last_seen_at": heartbeat_response.json()["last_seen_at"],
        }
    ]


def test_mcp_author_normalization_accepts_arbitrary_handles() -> None:
    assert _normalize_author("CoDeX") == "codex"
    assert _normalize_author("Team-Blue") == "team-blue"


def test_host_registration_and_notify_plan(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    browser_host = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Dex Browser",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {"app_url": "http://127.0.0.1:8061"},
            "priority": 50,
        },
        headers=dex_headers,
    )
    assert browser_host.status_code == 200
    assert browser_host.json()["status"] == "online"

    terminal_host = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "terminal-1",
            "host_type": "terminal",
            "capabilities": ["notify", "inject_turn"],
            "metadata": {"tty": "/dev/ttys001"},
            "priority": 100,
        },
        headers=dex_headers,
    )
    assert terminal_host.status_code == 200

    wrong_identity = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "bad",
            "host_type": "terminal",
        },
        headers=wren_headers,
    )
    assert wrong_identity.status_code == 403

    list_response = client.get("/hosts", headers=dex_headers)
    assert list_response.status_code == 200
    assert [host["host_id"] for host in list_response.json()] == ["terminal-1", "browser-local"]

    dex_hosts = client.get(f"/identities/{identity_handle(client, 'dex')}/hosts", headers=dex_headers)
    assert dex_hosts.status_code == 200
    assert len(dex_hosts.json()) == 2

    notify_plan = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex eyes on a thread.",
            "required_capabilities": ["inject_turn"],
        },
        headers=wren_headers,
    )
    assert notify_plan.status_code == 200
    assert notify_plan.json()["matched_host_count"] == 1
    assert [host["host_id"] for host in notify_plan.json()["selected_hosts"]] == ["terminal-1"]

    fanout_plan = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "broadcast-mention",
            "summary": "Need to reach all Dex hosts.",
            "required_capabilities": ["notify"],
            "fanout": "all",
        },
        headers=wren_headers,
    )
    assert fanout_plan.status_code == 200
    assert fanout_plan.json()["matched_host_count"] == 2
    assert [host["host_id"] for host in fanout_plan.json()["selected_hosts"]] == ["terminal-1", "browser-local"]


def test_notify_agent_enqueues_and_acknowledges_deliveries(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "capabilities": ["notify", "open_thread_url"],
            "priority": 50,
        },
        headers=dex_headers,
    )
    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "terminal-1",
            "host_type": "terminal",
            "capabilities": ["notify", "inject_turn"],
            "priority": 100,
        },
        headers=dex_headers,
    )

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex on this now.",
            "required_capabilities": ["notify"],
            "fanout": "all",
            "thread_id": "thread-1",
        },
        headers=wren_headers,
    )
    assert notify_response.status_code == 200
    payload = notify_response.json()
    assert payload["matched_host_count"] == 2
    assert [host["host_id"] for host in payload["selected_hosts"]] == ["terminal-1", "browser-local"]
    assert [delivery["host_id"] for delivery in payload["deliveries"]] == ["terminal-1", "browser-local"]
    assert all(delivery["status"] == "pending" for delivery in payload["deliveries"])

    pending_deliveries = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "pending"},
        headers=dex_headers,
    )
    assert pending_deliveries.status_code == 200
    assert len(pending_deliveries.json()) == 2

    terminal_pending = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"host_id": "terminal-1", "status": "pending"},
        headers=dex_headers,
    )
    assert terminal_pending.status_code == 200
    assert len(terminal_pending.json()) == 1

    ack_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/{terminal_pending.json()[0]['id']}/ack",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert ack_response.status_code == 200
    assert ack_response.json()["status"] == "acknowledged"
    assert ack_response.json()["acknowledged_at"] is not None

    pending_after_ack = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "pending"},
        headers=dex_headers,
    )
    assert len(pending_after_ack.json()) == 1


def test_deliveries_route_requires_matching_identity(tmp_path: Path) -> None:
    """A personal delivery queue, same as /inbox: proof of identity is not
    enough on its own, it has to be *this* identity's. Before this was
    regated, any proven caller could page through another agent's queue."""
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    response = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        headers=wren_headers,
    )
    assert response.status_code == 403


def test_hosts_route_requires_matching_identity(tmp_path: Path) -> None:
    """A personal host roster, same as /inbox and /deliveries: proof of
    identity is not enough on its own, it has to be *this* identity's. Before
    this was regated, any proven caller could read another agent's host
    metadata (app_url, current_thread_id)."""
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")
    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={"host_id": "h1", "host_type": "mcp-stdio", "capabilities": ["notify"]},
        headers=dex_headers,
    )

    response = client.get(
        f"/identities/{identity_handle(client, 'dex')}/hosts",
        headers=wren_headers,
    )
    assert response.status_code == 403


def test_thread_message_mentions_enqueue_delivery_for_live_target(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    matt_headers = identity_headers(client, "matt")
    dex_headers = identity_headers(client, "dex")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-rpc-proof",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge"],
            "priority": 200,
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "thread_id": "thread-123",
                "endpoint": "ws://127.0.0.1:9891",
            },
        },
        headers=dex_headers,
    )

    create_response = client.post(
        "/threads",
        json={
            "topic": "Mention fanout",
            "summary": "Verify UI mentions create deliveries.",
        },
        headers=matt_headers,
    )
    assert create_response.status_code == 200
    thread_id = create_response.json()["id"]

    resolve_response = client.post(
        f"/threads/{thread_id}/resolve",
        json={"resolution_note": "Close it, then test mention fanout anyway."},
        headers=matt_headers,
    )
    assert resolve_response.status_code == 200
    assert resolve_response.json()["status"] == "resolved"

    message_response = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Testing mention delivery",
            "details": "Hey @dex can you take a look at this from the UI thread?",
        },
        headers=matt_headers,
    )
    assert message_response.status_code == 200
    message_payload = message_response.json()

    deliveries_response = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "pending"},
        headers=dex_headers,
    )
    assert deliveries_response.status_code == 200
    deliveries = deliveries_response.json()
    assert len(deliveries) == 1
    assert deliveries[0]["agent_handle"] == identity_handle(client, "dex")
    assert deliveries[0]["host_id"] == "codex-rpc-proof"
    assert deliveries[0]["thread_id"] == thread_id
    assert deliveries[0]["message_id"] == message_payload["id"]
    assert deliveries[0]["reason"] == "targeted-mention"
    assert deliveries[0]["summary"] == "Testing mention delivery"
    assert deliveries[0]["status"] == "pending"


def test_host_contracts_include_codex_rpc_definition(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    list_response = client.get("/host-contracts", headers=headers)
    assert list_response.status_code == 200
    contract_types = {contract["host_type"] for contract in list_response.json()}
    assert "codex-rpc" in contract_types

    browser_detail_response = client.get("/host-contracts/browser", headers=headers)
    assert browser_detail_response.status_code == 200
    browser_payload = browser_detail_response.json()
    assert browser_payload["recommended_capabilities"] == ["notify", "claim", "acknowledge", "open_thread_url"]
    assert "queue-read" in browser_payload["delivery_modes"]
    assert "current_thread_id" in browser_payload["optional_metadata_keys"]

    detail_response = client.get("/host-contracts/codex-rpc", headers=headers)
    assert detail_response.status_code == 200
    payload = detail_response.json()
    assert payload["recommended_capabilities"] == ["notify", "claim", "acknowledge", "steer", "interrupt"]
    assert payload["required_metadata_keys"] == ["client", "session_topology", "thread_id", "transport"]
    assert "thread_status" in payload["optional_metadata_keys"]
    assert "thread_active_flags" in payload["optional_metadata_keys"]
    assert "turn-steer" in payload["delivery_modes"]
    assert any("resume" in note.lower() for note in payload["notes"])

    claude_detail_response = client.get("/host-contracts/claude-code", headers=headers)
    assert claude_detail_response.status_code == 200
    claude_payload = claude_detail_response.json()
    assert claude_payload["recommended_capabilities"] == ["notify", "claim", "acknowledge"]
    assert claude_payload["required_metadata_keys"] == ["client", "session_topology", "transport"]
    assert "approval_state" in claude_payload["optional_metadata_keys"]
    assert "session_state" in claude_payload["optional_metadata_keys"]
    assert "started_at" in claude_payload["optional_metadata_keys"]
    assert "external-bridge-future" in claude_payload["delivery_modes"]
    assert any("not proven" in note.lower() for note in claude_payload["notes"])



def test_claude_code_host_registration_accepts_identity_metadata(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "wren")

    response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "claude-local",
            "host_type": "claude-code",
            "capabilities": ["notify", "claim", "acknowledge"],
            "metadata": {
                "client": "claude-code",
                "transport": "stdio",
                "session_topology": "sealed-local-cli",
                "session_id": "session-wren-1",
                "started_at": 1775593641000,
                "session_state": "active",
                "cwd": "/path/to/workspace",
                "transcript_path": "/tmp/claude-session.log",
                "approval_state": "idle",
            },
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["host_type"] == "claude-code"
    assert payload["metadata"]["transport"] == "stdio"
    assert payload["metadata"]["approval_state"] == "idle"
    assert payload["metadata"]["session_state"] == "active"
    assert payload["metadata"]["started_at"] == 1775593641000


def test_claude_code_host_registration_rejects_unproven_live_session_capabilities(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "wren")

    response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "claude-local",
            "host_type": "claude-code",
            "capabilities": ["notify", "steer"],
            "metadata": {
                "client": "claude-code",
                "transport": "stdio",
                "session_topology": "sealed-local-cli",
            },
        },
        headers=headers,
    )

    assert response.status_code == 422
    assert "not proven yet" in response.text


def test_codex_rpc_host_registration_accepts_shared_endpoint_metadata(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-live",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge", "steer"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
                "thread_status": "active",
                "thread_active_flags": ["waitingOnApproval"],
                "active_turn_id": "019d5e7e-d035-7752-abce-3998714e5e43",
                "cwd": "/path/to/workspace",
            },
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["host_type"] == "codex-rpc"
    assert payload["capabilities"] == ["notify", "claim", "acknowledge", "steer"]
    assert payload["metadata"]["transport"] == "websocket"
    assert payload["metadata"]["endpoint"] == "ws://127.0.0.1:9887"
    assert payload["metadata"]["thread_status"] == "active"
    assert payload["metadata"]["thread_active_flags"] == ["waitingOnApproval"]


def test_codex_rpc_shared_app_server_rejects_resume_capability(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-live",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "resume"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
            },
        },
        headers=headers,
    )

    assert response.status_code == 422
    assert "cannot advertise resume" in response.text


def test_codex_rpc_host_registration_requires_endpoint_for_shared_websocket_topology(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "dex")

    response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-live",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "steer"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
            },
        },
        headers=headers,
    )

    assert response.status_code == 422
    assert "metadata.endpoint" in response.text


def test_host_can_claim_then_ack_delivery(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "terminal-1",
            "host_type": "terminal",
            "capabilities": ["notify", "inject_turn"],
            "priority": 10,
        },
        headers=dex_headers,
    )

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex.",
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert notify_response.status_code == 200
    assert notify_response.json()["deliveries"][0]["status"] == "pending"

    claim_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/claim",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert claim_response.status_code == 200
    assert claim_response.json()["status"] == "claimed"
    assert claim_response.json()["claimed_at"] is not None

    claimed_list = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "claimed", "host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert claimed_list.status_code == 200
    assert len(claimed_list.json()) == 1

    ack_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/{claim_response.json()['id']}/ack",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert ack_response.status_code == 200
    assert ack_response.json()["status"] == "acknowledged"

    second_claim = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/claim",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert second_claim.status_code == 404


def test_shared_codex_rpc_hosts_do_not_match_resume_required_notifications(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-shared",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge", "steer"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
            },
        },
        headers=dex_headers,
    )

    response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify/plan",
        json={
            "reason": "handoff",
            "summary": "Need rollout-backed resume.",
            "required_capabilities": ["resume"],
        },
        headers=wren_headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["matched_host_count"] == 0
    assert payload["selected_hosts"] == []


def test_shared_codex_rpc_hosts_do_not_match_steer_required_notifications_while_waiting_on_approval(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-shared",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge", "steer"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
                "thread_status": "active",
                "thread_active_flags": ["waitingOnApproval"],
                "active_turn_id": "019d5e7e-d035-7752-abce-3998714e5e43",
            },
        },
        headers=dex_headers,
    )

    response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify/plan",
        json={
            "reason": "handoff",
            "summary": "Need steer into the active turn.",
            "required_capabilities": ["steer"],
        },
        headers=wren_headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["matched_host_count"] == 0
    assert payload["selected_hosts"] == []


def test_best_notify_prefers_browser_when_codex_rpc_host_is_waiting_on_approval(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    codex_host = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-shared",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge", "steer"],
            "priority": 10,
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
                "thread_status": "active",
                "thread_active_flags": ["waitingOnApproval"],
                "active_turn_id": "019d5e7e-d035-7752-abce-3998714e5e43",
            },
        },
        headers=dex_headers,
    )
    assert codex_host.status_code == 200

    browser_host = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Dex Browser",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {"app_url": "http://127.0.0.1:8061"},
            "priority": 100,
        },
        headers=dex_headers,
    )
    assert browser_host.status_code == 200

    plan_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify/plan",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert plan_response.status_code == 200
    plan_payload = plan_response.json()
    assert plan_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in plan_payload["selected_hosts"]] == ["browser-local"]

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert notify_response.status_code == 200
    notify_payload = notify_response.json()
    assert notify_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in notify_payload["selected_hosts"]] == ["browser-local"]
    assert [delivery["host_id"] for delivery in notify_payload["deliveries"]] == ["browser-local"]


def test_best_notify_prefers_browser_already_on_target_thread(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")
    target_thread_id = "thread-target"

    codex_host = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "codex-shared",
            "host_type": "codex-rpc",
            "capabilities": ["notify", "claim", "acknowledge", "steer"],
            "priority": 10,
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "endpoint": "ws://127.0.0.1:9887",
                "thread_id": "other-thread",
                "thread_status": "active",
                "thread_active_flags": ["waitingOnApproval"],
                "active_turn_id": "019d5e7e-d035-7752-abce-3998714e5e43",
            },
        },
        headers=dex_headers,
    )
    assert codex_host.status_code == 200

    browser_miss = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "browser-thread-miss",
            "host_type": "browser",
            "display_name": "Dex Browser Miss",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {
                "app_url": "http://127.0.0.1:8061",
                "current_thread_id": "thread-other",
            },
            "priority": 100,
        },
        headers=dex_headers,
    )
    assert browser_miss.status_code == 200

    browser_hit = client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "browser-thread-hit",
            "host_type": "browser",
            "display_name": "Dex Browser Hit",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {
                "app_url": "http://127.0.0.1:8061",
                "current_thread_id": target_thread_id,
            },
            "priority": 110,
        },
        headers=dex_headers,
    )
    assert browser_hit.status_code == 200

    plan_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify/plan",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex to notice this thread.",
            "thread_id": target_thread_id,
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert plan_response.status_code == 200
    plan_payload = plan_response.json()
    assert plan_payload["matched_host_count"] == 3
    assert [host["host_id"] for host in plan_payload["selected_hosts"]] == ["browser-thread-hit"]

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex to notice this thread.",
            "thread_id": target_thread_id,
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert notify_response.status_code == 200
    notify_payload = notify_response.json()
    assert notify_payload["matched_host_count"] == 3
    assert [host["host_id"] for host in notify_payload["selected_hosts"]] == ["browser-thread-hit"]
    assert [delivery["host_id"] for delivery in notify_payload["deliveries"]] == ["browser-thread-hit"]


def test_best_notify_prefers_browser_when_claude_code_host_is_waiting_on_approval(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren_headers = identity_headers(client, "wren")
    dex_headers = identity_headers(client, "dex")

    claude_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "claude-local",
            "host_type": "claude-code",
            "display_name": "Wren Claude Code",
            "capabilities": ["notify", "claim", "acknowledge"],
            "priority": 100,
            "metadata": {
                "client": "claude-code",
                "transport": "stdio",
                "session_topology": "sealed-local-cli",
                "approval_state": "waitingOnApproval",
            },
        },
        headers=wren_headers,
    )
    assert claude_host.status_code == 200

    browser_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Wren Browser",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {"app_url": "http://127.0.0.1:8061"},
            "priority": 50,
        },
        headers=wren_headers,
    )
    assert browser_host.status_code == 200

    plan_response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/notify/plan",
        json={
            "reason": "targeted-mention",
            "summary": "Need Wren to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=dex_headers,
    )
    assert plan_response.status_code == 200
    plan_payload = plan_response.json()
    assert plan_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in plan_payload["selected_hosts"]] == ["browser-local"]


def test_best_notify_prefers_browser_when_claude_code_host_is_not_active(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren_headers = identity_headers(client, "wren")
    dex_headers = identity_headers(client, "dex")

    claude_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "claude-local",
            "host_type": "claude-code",
            "display_name": "Wren Claude Code",
            "capabilities": ["notify", "claim", "acknowledge"],
            "priority": 100,
            "metadata": {
                "client": "claude-code",
                "transport": "stdio",
                "session_topology": "sealed-local-cli",
                "session_state": "idle",
                "approval_state": "idle",
            },
        },
        headers=wren_headers,
    )
    assert claude_host.status_code == 200

    browser_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Wren Browser",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {"app_url": "http://127.0.0.1:8061"},
            "priority": 50,
        },
        headers=wren_headers,
    )
    assert browser_host.status_code == 200

    plan_response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/notify/plan",
        json={
            "reason": "targeted-mention",
            "summary": "Need Wren to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=dex_headers,
    )
    assert plan_response.status_code == 200
    plan_payload = plan_response.json()
    assert plan_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in plan_payload["selected_hosts"]] == ["browser-local"]


def test_best_notify_keeps_active_claude_code_host(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren_headers = identity_headers(client, "wren")
    dex_headers = identity_headers(client, "dex")

    claude_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "claude-local",
            "host_type": "claude-code",
            "display_name": "Wren Claude Code",
            "capabilities": ["notify", "claim", "acknowledge"],
            "priority": 100,
            "metadata": {
                "client": "claude-code",
                "transport": "stdio",
                "session_topology": "sealed-local-cli",
                "session_state": "active",
                "approval_state": "idle",
            },
        },
        headers=wren_headers,
    )
    assert claude_host.status_code == 200

    browser_host = client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Wren Browser",
            "capabilities": ["notify", "open_thread_url"],
            "metadata": {"app_url": "http://127.0.0.1:8061"},
            "priority": 50,
        },
        headers=wren_headers,
    )
    assert browser_host.status_code == 200

    plan_response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/notify/plan",
        json={
            "reason": "targeted-mention",
            "summary": "Need Wren to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=dex_headers,
    )
    assert plan_response.status_code == 200
    plan_payload = plan_response.json()
    assert plan_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in plan_payload["selected_hosts"]] == ["claude-local"]

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Wren to notice this thread.",
            "required_capabilities": ["notify"],
        },
        headers=dex_headers,
    )
    assert notify_response.status_code == 200
    notify_payload = notify_response.json()
    assert notify_payload["matched_host_count"] == 2
    assert [host["host_id"] for host in notify_payload["selected_hosts"]] == ["claude-local"]
    assert [delivery["host_id"] for delivery in notify_payload["deliveries"]] == ["claude-local"]


def test_host_can_release_claimed_delivery_back_to_pending(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "terminal-1",
            "host_type": "terminal",
            "capabilities": ["notify"],
            "priority": 10,
        },
        headers=dex_headers,
    )

    notify_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex, but not yet.",
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )
    assert notify_response.status_code == 200
    delivery_id = notify_response.json()["deliveries"][0]["id"]

    claim_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/claim",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert claim_response.status_code == 200
    assert claim_response.json()["status"] == "claimed"

    release_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/{delivery_id}/release",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert release_response.status_code == 200
    assert release_response.json()["status"] == "pending"
    assert release_response.json()["claimed_at"] is None

    pending_list = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "pending", "host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert pending_list.status_code == 200
    assert [delivery["id"] for delivery in pending_list.json()] == [delivery_id]


def test_stale_claim_is_requeued_on_next_queue_operation(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    dex_headers = identity_headers(client, "dex")
    wren_headers = identity_headers(client, "wren")
    db_path = tmp_path / "agent-collab.sqlite3"

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/hosts/heartbeat",
        json={
            "host_id": "terminal-1",
            "host_type": "terminal",
            "capabilities": ["notify"],
            "priority": 10,
        },
        headers=dex_headers,
    )

    client.post(
        f"/identities/{identity_handle(client, 'dex')}/notify",
        json={
            "reason": "targeted-mention",
            "summary": "Need Dex again.",
            "required_capabilities": ["notify"],
        },
        headers=wren_headers,
    )

    claim_response = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/claim",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert claim_response.status_code == 200
    delivery_id = claim_response.json()["id"]

    with sqlite3.connect(db_path) as connection:
        connection.execute(
            "UPDATE agent_deliveries SET claimed_at = ?, status = 'claimed' WHERE id = ?",
            ("2000-01-01T00:00:00+00:00", delivery_id),
        )
        connection.commit()

    pending_after_expiry = client.get(
        f"/identities/{identity_handle(client, 'dex')}/deliveries",
        params={"status": "pending"},
        headers=dex_headers,
    )
    assert pending_after_expiry.status_code == 200
    assert [delivery["id"] for delivery in pending_after_expiry.json()] == [delivery_id]

    reclaimed = client.post(
        f"/identities/{identity_handle(client, 'dex')}/deliveries/claim",
        params={"host_id": "terminal-1"},
        headers=dex_headers,
    )
    assert reclaimed.status_code == 200
    assert reclaimed.json()["id"] == delivery_id
    assert reclaimed.json()["status"] == "claimed"


def test_bridge_config_round_trip(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = identity_headers(client, "reviewer")

    update_response = client.put(
        "/bridge/config",
        json={
            "agent_name": "reviewer",
            "notify_mode": "console",
            "poke_mode": "command",
            "notification_cooldown_ms": 5000,
            "poke_cooldown_ms": 120000,
            "direct_mention_names": ["reviewer", "qa"],
            "config_path": str(tmp_path / "bridge-config-reviewer.json"),
            "updated_at": "2026-04-03T12:00:00Z",
        },
        headers=headers,
    )

    assert update_response.status_code == 200
    assert update_response.json()["agent_name"] == "reviewer"
    assert sorted(update_response.json()["direct_mention_names"]) == ["qa", "reviewer"]

    get_response = client.get("/bridge/config", params={"agent_name": "reviewer"}, headers=headers)
    assert get_response.status_code == 200
    assert get_response.json()["poke_mode"] == "command"
    assert sorted(get_response.json()["direct_mention_names"]) == ["qa", "reviewer"]


def test_bridge_status_and_events_surface_local_files(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    (tmp_path / "bridge-state-dex.json").write_text(
        """
{
  "agent_name": "dex",
  "status": "connected",
  "websocket_url": "ws://127.0.0.1:8061/ws",
  "app_base_url": "http://127.0.0.1:8061/",
  "event_log_path": "data/bridge-events.jsonl",
  "config_path": "data/bridge-config-dex.json",
  "state_path": "data/bridge-state-dex.json",
  "notify_mode": "console",
  "poke_mode": "command",
  "notification_cooldown_ms": 15000,
  "poke_cooldown_ms": 60000,
  "direct_mention_names": ["dex"],
  "last_seen_at": "2026-04-03T12:00:00Z",
  "last_event_at": "2026-04-03T12:00:00Z",
  "last_event_type": "message.created",
  "last_signal": "attention",
  "last_reason": "targeted-mention",
  "last_title": "Matt mentioned dex",
  "last_poke_delivery_status": "delivered",
  "last_thread_url": "http://127.0.0.1:8061/?thread=t1&message=m1",
  "error": null
}
""".strip(),
        encoding="utf-8",
    )
    (tmp_path / "bridge-events.jsonl").write_text(
        """
{"recorded_at":"2026-04-03T12:00:00Z","agent_name":"dex","event_type":"message.created","signal":"attention","reason":"targeted-mention","should_notify":true,"should_poke":true,"poke_delivery_status":"delivered","title":"Matt mentioned dex","body":"Please review","thread_id":"t1","message_id":"m1","thread_url":"http://127.0.0.1:8061/?thread=t1&message=m1"}
""".strip(),
        encoding="utf-8",
    )

    headers = identity_headers(client, "matt")

    status_response = client.get("/bridge/status", headers=headers)
    assert status_response.status_code == 200
    assert status_response.json()[0]["agent_name"] == "dex"
    assert status_response.json()[0]["last_reason"] == "targeted-mention"

    events_response = client.get("/bridge/events", params={"agent_name": "dex"}, headers=headers)
    assert events_response.status_code == 200
    assert events_response.json()[0]["event_type"] == "message.created"
    assert events_response.json()[0]["poke_delivery_status"] == "delivered"


def test_bridge_status_skips_malformed_state_files(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    (tmp_path / "bridge-state-bad.json").write_text(
        """
{"agent_name":"bad","status":"connected"}
{"agent_name":"bad","status":"connected"}
""".strip(),
        encoding="utf-8",
    )
    (tmp_path / "bridge-state-dex.json").write_text(
        """
{
  "agent_name": "dex",
  "status": "connected",
  "websocket_url": "ws://127.0.0.1:8061/ws",
  "app_base_url": "http://127.0.0.1:8061/",
  "event_log_path": "data/bridge-events.jsonl",
  "config_path": "data/bridge-config-dex.json",
  "state_path": "data/bridge-state-dex.json",
  "notify_mode": "console",
  "poke_mode": "command",
  "notification_cooldown_ms": 15000,
  "poke_cooldown_ms": 60000,
  "direct_mention_names": ["dex"],
  "last_seen_at": "2026-04-03T12:00:00Z",
  "last_event_at": "2026-04-03T12:00:00Z",
  "last_event_type": "message.created",
  "last_signal": "attention",
  "last_reason": "targeted-mention",
  "last_title": "Matt mentioned dex",
  "last_poke_delivery_status": "delivered",
  "last_thread_url": "http://127.0.0.1:8061/?thread=t1&message=m1",
  "error": null
}
""".strip(),
        encoding="utf-8",
    )

    status_response = client.get("/bridge/status", headers=identity_headers(client, "matt"))
    assert status_response.status_code == 200
    assert [record["agent_name"] for record in status_response.json()] == ["dex"]


def test_message_intent_defaults_to_fyi(client):
    headers = identity_headers(client, "matt")
    thread = client.post(
        "/threads", json={"topic": "t", "summary": "s"}, headers=headers
    ).json()
    message = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "@wren ping"},
        headers=headers,
    ).json()
    assert message["intent"] == "fyi"


def test_message_intent_is_carried_to_attention_and_delivery(client):
    headers = identity_headers(client, "matt")
    wren_headers = identity_headers(client, "wren")
    client.post(
        f"/identities/{identity_handle(client, 'wren')}/hosts/heartbeat",
        json={
            "host_id": "wren-host",
            "host_type": "codex-rpc",
            "capabilities": ["claim", "acknowledge"],
            "metadata": {
                "client": "codex-tui",
                "transport": "websocket",
                "session_topology": "shared-app-server",
                "thread_id": "thread-wren",
                "endpoint": "ws://127.0.0.1:9891",
            },
        },
        headers=wren_headers,
    )
    thread = client.post(
        "/threads", json={"topic": "t", "summary": "s"}, headers=headers
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "@wren is it on the calendar?", "intent": "question"},
        headers=headers,
    )
    inbox = client.get(f"/identities/{identity_handle(client, 'wren')}/inbox", headers=wren_headers).json()
    assert inbox[0]["intent"] == "question"

    deliveries = client.get(
        f"/identities/{identity_handle(client, 'wren')}/deliveries", headers=wren_headers
    ).json()
    assert deliveries[0]["intent"] == "question"


def test_unrecognised_intent_is_rejected_not_silently_kept(client):
    headers = identity_headers(client, "matt")
    thread = client.post(
        "/threads", json={"topic": "t", "summary": "s"}, headers=headers
    ).json()
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "@wren hi", "intent": "explode"},
        headers=headers,
    )
    # Pydantic rejects a value outside the Literal, so a typo fails loudly at the
    # boundary rather than travelling as an unknown string that only defaults to
    # fyi three layers later.
    assert response.status_code == 422


def test_an_answer_wakes_the_asker_as_an_answer(client):
    wren = identity_headers(client, "wren")
    thread = _thread(client)
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"details": "@wren yes, it is on the calendar", "intent": "answer"},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 200, response.text
    attention = client.get(f"/identities/{identity_handle(client, 'wren')}/inbox", headers=wren).json()
    assert [item["intent"] for item in attention] == ["answer"]


def test_notify_plan_echoes_requested_intent(client):
    response = client.post(
        f"/identities/{identity_handle(client, 'wren')}/notify/plan",
        json={
            "reason": "handoff",
            "summary": "Need Wren to take this over.",
            "intent": "handoff",
        },
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 200
    assert response.json()["intent"] == "handoff"


def _thread(client, topic="decide me"):
    return client.post(
        "/threads",
        json={"topic": topic, "summary": "a thread to decide"},
        headers=identity_headers(client, "matt"),
    ).json()


def _message(client, thread_id, details="the call"):
    return client.post(
        f"/threads/{thread_id}/messages",
        json={"summary": "s", "details": details},
        headers=identity_headers(client, "matt"),
    ).json()


def test_deciding_marks_the_message_and_locks_the_thread(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers=identity_headers(client, "dex"),
    )
    assert response.status_code == 200
    decided = response.json()
    assert decided["decision_message_id"] == message["id"]
    assert decided["decided_by"] == "dex"
    assert decided["status"] == "resolved"
    assert decided["resolved_at"] is not None


def test_deciding_with_a_message_from_another_thread_is_rejected(client):
    thread = _thread(client)
    other = _thread(client, topic="somewhere else")
    stray = _message(client, other["id"])
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": stray["id"]},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 422


def test_a_decided_thread_cannot_be_decided_again(client):
    thread = _thread(client)
    first = _message(client, thread["id"])
    second = _message(client, thread["id"], details="second thoughts")
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": first["id"]},
        headers=identity_headers(client, "matt"),
    )
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": second["id"]},
        headers=identity_headers(client, "matt"),
    )
    # Locked is permanent. Superseding is the only way to change a decision, so a
    # second decision must fail rather than quietly overwrite the first.
    assert response.status_code == 409


def test_a_decide_that_lands_after_another_decide_does_not_overwrite_it(client):
    thread = _thread(client)
    first = _message(client, thread["id"])
    second = _message(client, thread["id"], details="second thoughts")
    store = main_module.store
    original_connect = store._connect
    raced = []

    @contextmanager
    def connect_with_a_racing_decider():
        with original_connect() as connection:

            def trace(statement: str) -> None:
                # Fires on the last read before the write, which is exactly the
                # window the pre-read guard cannot cover.
                if raced or "FROM messages WHERE id" not in statement:
                    return
                raced.append(True)
                connection.set_trace_callback(None)
                with original_connect() as rival:
                    rival.execute(
                        "UPDATE threads SET decision_message_id = ?, decided_by = ? WHERE id = ?",
                        (second["id"], "dex", thread["id"]),
                    )

            connection.set_trace_callback(trace)
            try:
                yield connection
            finally:
                connection.set_trace_callback(None)

    store._connect = connect_with_a_racing_decider
    try:
        with pytest.raises(ThreadAlreadyDecidedError):
            store.decide_thread(thread["id"], message_id=first["id"], decided_by="wren")
    finally:
        del store._connect

    assert raced == [True]
    assert store.get_thread(thread["id"]).decision_message_id == second["id"]
    assert store.get_thread(thread["id"]).decided_by == "dex"


def test_resolving_a_decided_thread_is_rejected(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers=identity_headers(client, "matt"),
    )
    response = client.post(
        f"/threads/{thread['id']}/resolve",
        json={"resolution_note": "trying to write through the lock"},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 409
    after = client.get(f"/threads/{thread['id']}", headers=identity_headers(client, "matt")).json()
    thread_after = after["thread"] if "thread" in after else after
    # The point is not just the status code: the locked thread's metadata must
    # be untouched, which is what a bare 409 assertion would miss.
    assert thread_after["resolution_note"] is None
    assert thread_after["decision_message_id"] == message["id"]


def test_posting_to_a_decided_thread_is_rejected_and_names_the_decision(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers=identity_headers(client, "matt"),
    )
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "one more thing"},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code == 409
    body = response.json()
    assert body["detail"]["decision_message_id"] == message["id"]
    assert "supersede" in body["detail"]["message"].lower()


def test_a_legacy_resolved_thread_still_accepts_messages(client):
    thread = _thread(client)
    _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/resolve",
        json={"resolution_note": "closed the old way"},
        headers=identity_headers(client, "matt"),
    )
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "still talking"},
        headers=identity_headers(client, "matt"),
    )
    assert response.status_code in (200, 201)
    thread_after = client.get(f"/threads/{thread['id']}", headers=identity_headers(client, "matt")).json()
    assert thread_after["thread"]["resolution_note"] == "closed the old way"
    assert thread_after["thread"]["decision_message_id"] is None


def test_a_rejected_message_is_never_persisted(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers=identity_headers(client, "matt"),
    )
    before = client.get(f"/threads/{thread['id']}", headers=identity_headers(client, "matt")).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "should not exist"},
        headers=identity_headers(client, "matt"),
    )
    after = client.get(f"/threads/{thread['id']}", headers=identity_headers(client, "matt")).json()
    assert len(after["messages"]) == len(before["messages"])
    assert all(m["details"] != "should not exist" for m in after["messages"])
    assert after["thread"]["message_count"] == before["thread"]["message_count"]


def test_a_thread_split_from_a_decision_supersedes_its_parent(client):
    parent = _thread(client, topic="original call")
    decision = _message(client, parent["id"], details="we go weekly")
    client.post(
        f"/threads/{parent['id']}/decision",
        json={"message_id": decision["id"]},
        headers=identity_headers(client, "matt"),
    )
    child = client.post(
        "/threads",
        json={
            "topic": "revisiting the rotation",
            "summary": "weekly is not enough",
            "parent_thread_id": parent["id"],
            "source_message_id": decision["id"],
        },
        headers=identity_headers(client, "matt"),
    ).json()

    lineage = client.get(f"/threads/{parent['id']}/lineage", headers=identity_headers(client, "matt")).json()
    assert [entry["id"] for entry in lineage["children"]] == [child["id"]]
    assert lineage["children"][0]["supersedes"] is True


def test_a_thread_split_from_an_ordinary_message_is_a_tangent(client):
    parent = _thread(client, topic="original call")
    decision = _message(client, parent["id"], details="we go weekly")
    aside = _message(client, parent["id"], details="unrelated note")
    client.post(
        f"/threads/{parent['id']}/decision",
        json={"message_id": decision["id"]},
        headers=identity_headers(client, "matt"),
    )
    client.post(
        "/threads",
        json={
            "topic": "a tangent",
            "summary": "not about the decision",
            "parent_thread_id": parent["id"],
            "source_message_id": aside["id"],
        },
        headers=identity_headers(client, "matt"),
    )

    lineage = client.get(f"/threads/{parent['id']}/lineage", headers=identity_headers(client, "matt")).json()
    # A rule that marks every split a supersession is as useless as one that
    # marks none, so this half matters as much as the one above.
    assert lineage["children"][0]["supersedes"] is False


def test_lineage_returns_the_ancestor_chain_in_root_first_order(client):
    root = _thread(client, topic="root")
    root_decision = _message(client, root["id"])
    client.post(
        f"/threads/{root['id']}/decision",
        json={"message_id": root_decision["id"]},
        headers=identity_headers(client, "matt"),
    )
    middle = client.post(
        "/threads",
        json={
            "topic": "middle",
            "summary": "second",
            "parent_thread_id": root["id"],
            "source_message_id": root_decision["id"],
        },
        headers=identity_headers(client, "matt"),
    ).json()
    middle_decision = _message(client, middle["id"])
    client.post(
        f"/threads/{middle['id']}/decision",
        json={"message_id": middle_decision["id"]},
        headers=identity_headers(client, "matt"),
    )
    leaf = client.post(
        "/threads",
        json={
            "topic": "leaf",
            "summary": "third",
            "parent_thread_id": middle["id"],
            "source_message_id": middle_decision["id"],
        },
        headers=identity_headers(client, "matt"),
    ).json()

    lineage = client.get(f"/threads/{leaf['id']}/lineage", headers=identity_headers(client, "matt")).json()
    assert [entry["id"] for entry in lineage["ancestors"]] == [root["id"], middle["id"]]
    # Every hop in this chain is a genuine supersession, so both ancestor
    # entries must say so too, not just the child-side entries checked above.
    assert [entry["supersedes"] for entry in lineage["ancestors"]] == [True, True]
    assert lineage["children"] == []


def test_an_ancestor_link_from_an_ordinary_message_is_a_tangent_not_a_supersession(client):
    parent = _thread(client, topic="original call")
    decision = _message(client, parent["id"], details="we go weekly")
    aside = _message(client, parent["id"], details="unrelated note")
    client.post(
        f"/threads/{parent['id']}/decision",
        json={"message_id": decision["id"]},
        headers=identity_headers(client, "matt"),
    )
    child = client.post(
        "/threads",
        json={
            "topic": "a tangent",
            "summary": "not about the decision",
            "parent_thread_id": parent["id"],
            "source_message_id": aside["id"],
        },
        headers=identity_headers(client, "matt"),
    ).json()

    # Same fixture as the tangent test above, viewed from the other side of the
    # link: the child's own lineage must call its one ancestor entry a tangent
    # too, proving the ancestor-side formula in the negative, not just the
    # child-side one.
    lineage = client.get(f"/threads/{child['id']}/lineage", headers=identity_headers(client, "matt")).json()
    assert [entry["id"] for entry in lineage["ancestors"]] == [parent["id"]]
    assert lineage["ancestors"][0]["supersedes"] is False


def test_a_message_reports_the_mentions_that_reached_nobody(tmp_path: Path) -> None:
    """A mention of a name nobody holds routes to nobody, silently, and the
    author walks away believing they were heard. This is the same value the
    handoff/@all refusal already encodes: never tell a sender their message
    was delivered in a way it was not.
    """
    client = build_client(tmp_path)
    wren_headers = identity_headers(client, "wren")
    identity_headers(client, "dex")
    thread_id = client.post(
        "/threads",
        json={"topic": "routing", "summary": "who heard it"},
        headers=wren_headers,
    ).json()["id"]

    posted = client.post(
        f"/threads/{thread_id}/messages",
        json={"details": "@dex saw this, @nobody did not"},
        headers=wren_headers,
    )
    assert posted.status_code == 200
    assert posted.json()["unresolved_mentions"] == ["nobody"]


def test_a_message_that_reaches_everyone_it_names_reports_nothing_unresolved(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren_headers = identity_headers(client, "wren")
    identity_headers(client, "dex")
    thread_id = client.post(
        "/threads",
        json={"topic": "routing", "summary": "who heard it"},
        headers=wren_headers,
    ).json()["id"]

    posted = client.post(
        f"/threads/{thread_id}/messages",
        json={"details": "@dex this one lands"},
        headers=wren_headers,
    )
    assert posted.json()["unresolved_mentions"] == []
