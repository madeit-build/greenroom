from pathlib import Path

from fastapi.testclient import TestClient

from agent_collab.mcp_server import _normalize_author
from agent_collab.main import app
from agent_collab.store import CollaborationStore


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    import agent_collab.main as main_module

    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    return TestClient(app)


def test_thread_lifecycle(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "codex"}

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
            "repo": "Made-I-T/closet-catalog",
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

    filtered_response = client.get("/threads", params={"repo": "Made-I-T/closet-catalog", "branch": "feature/bulk-upload-phase3"})
    assert filtered_response.status_code == 200
    assert len(filtered_response.json()) == 1

    detail_response = client.get(f"/threads/{thread_id}")
    assert detail_response.status_code == 200
    detail_payload = detail_response.json()
    assert detail_payload["thread"]["topic"] == "Bulk upload API contract"
    assert detail_payload["thread"]["message_count"] == 1
    assert detail_payload["thread"]["has_action_requested"] is True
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
    headers = {"X-Agent-Name": "dex"}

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
    )
    assert replay_response.status_code == 200
    assert [message["id"] for message in replay_response.json()["messages"]] == [second_message.json()["id"]]

    list_response = client.get("/threads")
    assert list_response.status_code == 200
    assert list_response.json()[0]["has_action_requested"] is False

    mark_read_response = client.post(
        f"/threads/{thread_id}/read",
        params={"last_read_message_id": second_message.json()["id"]},
        headers=headers,
    )
    assert mark_read_response.status_code == 200
    assert mark_read_response.json()["thread_id"] == thread_id
    assert mark_read_response.json()["agent_name"] == "dex"
    assert mark_read_response.json()["last_read_message_id"] == second_message.json()["id"]


def test_websocket_emits_typed_events(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "dex"}

    create_response = client.post(
        "/threads",
        json={
            "topic": "WS payloads",
            "summary": "Typed events should be emitted.",
        },
        headers=headers,
    )
    thread_id = create_response.json()["id"]

    with client.websocket_connect("/ws") as websocket:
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
    assert typed_payload["message"]["summary"] == "Schema draft"
    assert changed_payload == {"type": "thread.changed"}


def test_write_endpoints_require_agent_name_header(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    response = client.post(
        "/threads",
        json={
            "topic": "Missing identity",
            "summary": "This should fail without an agent header.",
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "X-Agent-Name header is required."


def test_session_config_reflects_default_identity_without_token_requirement(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    response = client.get("/session/config")

    assert response.status_code == 200
    assert response.json() == {
        "default_agent_name": "matt",
        "auth_token_required": False,
        "app_name": "agent-collab",
    }


def test_presence_heartbeat_and_listing(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    heartbeat_response = client.post(
        "/presence/heartbeat",
        json={
            "client_type": "browser",
            "current_repo": "Made-I-T/closet-catalog",
            "current_branch": "main",
            "avatar": "M",
        },
        headers={"X-Agent-Name": "matt"},
    )

    assert heartbeat_response.status_code == 200
    assert heartbeat_response.json()["agent_name"] == "matt"
    assert heartbeat_response.json()["status"] == "online"

    list_response = client.get("/presence")

    assert list_response.status_code == 200
    assert list_response.json() == [
        {
            "agent_name": "matt",
            "client_type": "browser",
            "current_repo": "Made-I-T/closet-catalog",
            "current_branch": "main",
            "avatar": "M",
            "status": "online",
            "last_seen_at": heartbeat_response.json()["last_seen_at"],
        }
    ]


def test_mcp_author_normalization_accepts_codex() -> None:
    assert _normalize_author("CoDeX") == "codex"
