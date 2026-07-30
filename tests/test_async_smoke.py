from pathlib import Path

from fastapi.testclient import TestClient

from agent_collab.main import app


def test_websocket_emits_delivery_changed_for_notify(tmp_path: Path) -> None:
    client = TestClient(app)
    dex_headers = {"X-Identity-Handle": "dex"}
    wren_headers = {"X-Identity-Handle": "wren"}

    thread_response = client.post(
        "/threads",
        json={
            "topic": "Async notify",
            "summary": "Delivery changed events should be emitted.",
        },
        headers=dex_headers,
    )
    assert thread_response.status_code == 200
    thread_id = thread_response.json()["id"]

    host_response = client.post(
        "/identities/dex/hosts/heartbeat",
        json={
            "host_id": "browser-local",
            "host_type": "browser",
            "display_name": "Dex Browser",
            "capabilities": ["notify", "claim", "acknowledge", "open_thread_url"],
            "metadata": {
                "app_url": "http://127.0.0.1:8061",
                "current_thread_id": thread_id,
            },
            "priority": 20,
        },
        headers=dex_headers,
    )
    assert host_response.status_code == 200

    with client.websocket_connect("/ws") as websocket:
        websocket.send_text("ready")

        notify_response = client.post(
            "/identities/dex/notify",
            json={
                "reason": "targeted-mention",
                "summary": "Need Dex to notice this thread.",
                "thread_id": thread_id,
                "required_capabilities": ["notify"],
            },
            headers=wren_headers,
        )
        assert notify_response.status_code == 200

        delivery_changed = websocket.receive_json()

    assert delivery_changed == {"type": "delivery.changed"}
