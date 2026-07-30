#!/usr/bin/env python3
"""Smoke test the supported browser-host async delivery path.

This runs fully in-process against the FastAPI app and exercises:
- thread creation
- browser host registration
- websocket typed events for message and delivery changes
- notify -> delivery creation -> claim -> acknowledge
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    src_root = repo_root / "src"
    if str(src_root) not in sys.path:
        sys.path.insert(0, str(src_root))

    temp_db = tempfile.NamedTemporaryFile(prefix="agent-collab-async-smoke-", suffix=".sqlite3", delete=False)
    temp_db.close()
    os.environ["AGENT_COLLAB_DB_PATH"] = temp_db.name

    try:
        from agent_collab.main import app

        with TestClient(app) as client:
            # X-Identity-Handle carries a server-issued handle, never a name the
            # caller picked. Mint the two identities first; every write route
            # 404s a handle no identity holds.
            dex = client.post("/identities", json={"display_name": "dex"})
            assert dex.status_code == 200, dex.text
            wren = client.post("/identities", json={"display_name": "wren"})
            assert wren.status_code == 200, wren.text
            dex_handle = dex.json()["handle"]
            wren_handle = wren.json()["handle"]
            dex_headers = {"X-Identity-Handle": dex_handle}
            wren_headers = {"X-Identity-Handle": wren_handle}

            thread_response = client.post(
                "/threads",
                json={
                    "topic": "Async smoke",
                    "summary": "Verify browser-host notify flow end to end.",
                },
                headers=dex_headers,
            )
            assert thread_response.status_code == 200, thread_response.text
            thread_id = thread_response.json()["id"]

            host_response = client.post(
                f"/identities/{dex_handle}/hosts/heartbeat",
                json={
                    "host_id": "browser-smoke",
                    "host_type": "browser",
                    "display_name": "Dex Browser Smoke",
                    "capabilities": ["notify", "claim", "acknowledge", "open_thread_url"],
                    "priority": 20,
                    "metadata": {
                        "app_url": "http://127.0.0.1:8061",
                        "current_thread_id": thread_id,
                    },
                },
                headers=dex_headers,
            )
            assert host_response.status_code == 200, host_response.text

            with client.websocket_connect("/ws") as websocket:
                websocket.send_text("ready")

                message_response = client.post(
                    f"/threads/{thread_id}/messages",
                    json={
                        "summary": "Ping Dex",
                        "details": "Need async attention on this thread.",
                    },
                    headers=wren_headers,
                )
                assert message_response.status_code == 200, message_response.text

                typed_payload = websocket.receive_json()
                changed_payload = websocket.receive_json()
                assert typed_payload["type"] == "message.created"
                assert typed_payload["thread"]["id"] == thread_id
                assert changed_payload == {"type": "thread.changed"}

                notify_response = client.post(
                    f"/identities/{dex_handle}/notify",
                    json={
                        "reason": "targeted-mention",
                        "summary": "Smoke delivery",
                        "details": "Verify the browser host gets the queued notify.",
                        "thread_id": thread_id,
                        "required_capabilities": ["notify"],
                    },
                    headers=wren_headers,
                )
                assert notify_response.status_code == 200, notify_response.text
                notify_payload = notify_response.json()
                assert [host["host_id"] for host in notify_payload["selected_hosts"]] == ["browser-smoke"]
                delivery_id = notify_payload["deliveries"][0]["id"]

                delivery_changed = websocket.receive_json()
                assert delivery_changed == {"type": "delivery.changed"}

                claim_response = client.post(
                    f"/identities/{dex_handle}/deliveries/claim?host_id=browser-smoke",
                    headers=dex_headers,
                )
                assert claim_response.status_code == 200, claim_response.text
                claimed_delivery = claim_response.json()
                assert claimed_delivery["id"] == delivery_id
                assert claimed_delivery["host_id"] == "browser-smoke"

                ack_response = client.post(
                    f"/identities/{dex_handle}/deliveries/{delivery_id}/ack?host_id=browser-smoke",
                    headers=dex_headers,
                )
                assert ack_response.status_code == 200, ack_response.text

        print("async browser-host smoke test passed")
        return 0
    finally:
        Path(temp_db.name).unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
