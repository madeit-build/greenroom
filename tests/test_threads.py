from pathlib import Path

from fastapi.testclient import TestClient

from agent_collab.main import app
from agent_collab.store import CollaborationStore


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    import agent_collab.main as main_module

    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    return TestClient(app)


def test_thread_lifecycle(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "dex"}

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
    assert created_thread["created_by"] == "dex"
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
    assert len(detail_payload["messages"]) == 1
    assert detail_payload["messages"][0]["author"] == "dex"

    resolve_response = client.post(
        f"/threads/{thread_id}/resolve",
        json={"resolution_note": "Aligned on selected and ready."},
        headers=headers,
    )
    assert resolve_response.status_code == 200
    assert resolve_response.json()["status"] == "resolved"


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
