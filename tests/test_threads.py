from pathlib import Path

from fastapi.testclient import TestClient

from agent_collab.mcp_server import _normalize_author
from agent_collab.main import app
from agent_collab.store import CollaborationStore
from agent_collab.ui import render_home_html


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    import agent_collab.main as main_module

    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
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
    assert list_response.json()[0]["last_message_author"] == "dex"

    mark_read_response = client.post(
        f"/threads/{thread_id}/read",
        params={"last_read_message_id": second_message.json()["id"]},
        headers=headers,
    )
    assert mark_read_response.status_code == 200
    assert mark_read_response.json()["thread_id"] == thread_id
    assert mark_read_response.json()["agent_name"] == "dex"
    assert mark_read_response.json()["last_read_message_id"] == second_message.json()["id"]


def test_thread_topic_filter_matches_message_content(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "dex"}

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

    filtered_response = client.get("/threads", params={"topic": "spotify"})
    assert filtered_response.status_code == 200
    payload = filtered_response.json()
    assert [thread["id"] for thread in payload] == [matching_thread["id"]]
    assert payload[0]["latest_message_has_broadcast"] is True
    assert payload[0]["latest_message_mentions"] == ["dex"]


def test_follow_up_thread_linkage_round_trips(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "dex"}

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

    detail_response = client.get(f"/threads/{follow_up_thread['id']}")
    assert detail_response.status_code == 200
    assert detail_response.json()["thread"]["parent_thread_id"] == parent_thread_id
    assert detail_response.json()["thread"]["source_message_id"] == source_message_id


def test_follow_up_thread_requires_valid_parent_and_source_linkage(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    headers = {"X-Agent-Name": "dex"}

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
    assert typed_payload["thread"]["last_message_author"] == "dex"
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
        "default_agent_name": "agent",
        "auth_token_required": False,
        "app_name": "agent-collab",
    }


def test_home_html_cache_busts_static_assets() -> None:
    html = render_home_html()

    assert '<link rel="stylesheet" href="/static/app.css?v=' in html
    assert '<script type="module" src="/static/app.js?v=' in html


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


def test_mcp_author_normalization_accepts_arbitrary_handles() -> None:
    assert _normalize_author("CoDeX") == "codex"
    assert _normalize_author("Team-Blue") == "team-blue"


def test_bridge_config_round_trip(tmp_path: Path) -> None:
    client = build_client(tmp_path)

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
        headers={"X-Agent-Name": "reviewer"},
    )

    assert update_response.status_code == 200
    assert update_response.json()["agent_name"] == "reviewer"
    assert sorted(update_response.json()["direct_mention_names"]) == ["qa", "reviewer"]

    get_response = client.get("/bridge/config", params={"agent_name": "reviewer"})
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

    status_response = client.get("/bridge/status")
    assert status_response.status_code == 200
    assert status_response.json()[0]["agent_name"] == "dex"
    assert status_response.json()[0]["last_reason"] == "targeted-mention"

    events_response = client.get("/bridge/events", params={"agent_name": "dex"})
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

    status_response = client.get("/bridge/status")
    assert status_response.status_code == 200
    assert [record["agent_name"] for record in status_response.json()] == ["dex"]


def test_agent_inbox_tracks_mentions_acks_and_resolution(tmp_path: Path) -> None:
    client = build_client(tmp_path)

    client.post(
        "/presence/heartbeat",
        json={"client_type": "mcp", "avatar": "DX"},
        headers={"X-Agent-Name": "dex"},
    )
    client.post(
        "/presence/heartbeat",
        json={"client_type": "mcp", "avatar": "WR"},
        headers={"X-Agent-Name": "wren"},
    )

    thread_response = client.post(
        "/threads",
        json={
            "topic": "Dex inbox proof",
            "summary": "Need explicit durable attention records.",
        },
        headers={"X-Agent-Name": "matt"},
    )
    thread_id = thread_response.json()["id"]

    message_response = client.post(
        f"/threads/{thread_id}/messages",
        json={
            "summary": "Need eyes on this",
            "details": "Hey @dex this needs your review. Also @all please be aware.",
            "action_requested": "Confirm the plan with @dex.",
        },
        headers={"X-Agent-Name": "matt"},
    )
    assert message_response.status_code == 200
    message_id = message_response.json()["id"]

    dex_inbox_response = client.get("/agents/dex/inbox")
    assert dex_inbox_response.status_code == 200
    dex_inbox = dex_inbox_response.json()
    assert len(dex_inbox) == 1
    assert dex_inbox[0]["attention"]["message_id"] == message_id
    assert dex_inbox[0]["attention"]["reason"] == "targeted-mention"
    assert dex_inbox[0]["message"]["author"] == "matt"
    assert dex_inbox[0]["thread"]["topic"] == "Dex inbox proof"

    wren_inbox_response = client.get("/agents/wren/inbox")
    assert wren_inbox_response.status_code == 200
    wren_inbox = wren_inbox_response.json()
    assert len(wren_inbox) == 1
    assert wren_inbox[0]["attention"]["reason"] == "broadcast-mention"

    ack_response = client.post(
        f"/agents/dex/inbox/{dex_inbox[0]['attention']['id']}/ack",
        headers={"X-Agent-Name": "dex"},
    )
    assert ack_response.status_code == 200
    assert ack_response.json()["status"] == "acknowledged"

    acknowledged_response = client.get("/agents/dex/inbox", params={"status": "acknowledged"})
    assert acknowledged_response.status_code == 200
    assert [item["attention"]["id"] for item in acknowledged_response.json()] == [dex_inbox[0]["attention"]["id"]]

    wrong_agent_ack = client.post(
        f"/agents/dex/inbox/{dex_inbox[0]['attention']['id']}/ack",
        headers={"X-Agent-Name": "wren"},
    )
    assert wrong_agent_ack.status_code == 403

    resolve_response = client.post(
        f"/threads/{thread_id}/resolve",
        json={"resolution_note": "Done."},
        headers={"X-Agent-Name": "matt"},
    )
    assert resolve_response.status_code == 200

    cleared_response = client.get("/agents/wren/inbox", params={"status": "cleared"})
    assert cleared_response.status_code == 200
    assert len(cleared_response.json()) == 1
    assert cleared_response.json()[0]["attention"]["message_id"] == message_id
