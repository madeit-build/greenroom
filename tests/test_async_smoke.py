from pathlib import Path

from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app
from agent_collab.security import WS_AUTH_SUBPROTOCOL
from agent_collab.store import CollaborationStore


def test_websocket_emits_delivery_changed_for_notify(tmp_path: Path) -> None:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    client = TestClient(app)

    # X-Identity-Handle carries a handle the server issued, never a name the
    # caller picked: every write route requires it plus the credential minted
    # alongside it, and 401s a handle/token pair that doesn't prove out.
    dex_minted = client.post("/identities", json={"display_name": "dex"}).json()
    wren_minted = client.post("/identities", json={"display_name": "wren"}).json()
    dex = dex_minted["handle"]
    wren = wren_minted["handle"]
    dex_headers = {"X-Identity-Handle": dex, "X-Identity-Token": dex_minted["credential"]}
    wren_headers = {"X-Identity-Handle": wren, "X-Identity-Token": wren_minted["credential"]}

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
        f"/identities/{dex}/hosts/heartbeat",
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

    # WS /ws proves identity via the Sec-WebSocket-Protocol subprotocol list
    # (not a query param, which would leak the token into access/proxy logs);
    # `handle` is not a secret and stays a query param.
    with client.websocket_connect(
        f"/ws?handle={dex}", subprotocols=[WS_AUTH_SUBPROTOCOL, dex_minted["credential"]]
    ) as websocket:
        websocket.send_text("ready")

        notify_response = client.post(
            f"/identities/{dex}/notify",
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
