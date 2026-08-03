from agent_collab.models import (
    CLAIM_STATUS_CLAIMED,
    ClaimCreateRequest,
    ClaimRecord,
)


def test_claim_create_request_has_no_holder_field():
    """Authorship comes from the authenticated identity, never the caller."""
    assert "holder_handle" not in ClaimCreateRequest.model_fields
    assert "holder_display_name" not in ClaimCreateRequest.model_fields


def test_claim_defaults_to_claimed():
    claim = ClaimRecord(
        id="c-1",
        thread_id="t-1",
        holder_handle="agt_abc",
        holder_display_name="kestrel",
        label="TUI navigation",
    )
    assert claim.status == CLAIM_STATUS_CLAIMED
    assert claim.note is None
    assert claim.source_message_id is None


# The harness mirrors tests/test_threads.py: identities are minted once per
# TestClient and cached, since every claim needs a proven caller.
from pathlib import Path
from weakref import WeakKeyDictionary

from fastapi.testclient import TestClient
import pytest
import agent_collab.main as main_module

from agent_collab.main import app
from agent_collab.store import CollaborationStore


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


_IDENTITIES: "WeakKeyDictionary[TestClient, dict[str, dict]]" = WeakKeyDictionary()


def headers_for(client: TestClient, display_name: str) -> dict[str, str]:
    cache = _IDENTITIES.setdefault(client, {})
    if display_name not in cache:
        response = client.post("/identities", json={"display_name": display_name, "avatar": None})
        assert response.status_code == 200
        cache[display_name] = response.json()
    record = cache[display_name]
    return {"X-Identity-Handle": record["handle"], "X-Identity-Token": record["credential"]}


def make_thread(client: TestClient, headers: dict[str, str]) -> str:
    response = client.post(
        "/threads", json={"topic": "TUI polish", "summary": "splitting the work"}, headers=headers
    )
    assert response.status_code == 200
    return response.json()["id"]


def test_a_claim_records_the_authenticated_holder(client):
    auth = headers_for(client, "kestrel")
    thread_id = make_thread(client, auth)
    response = client.post(
        f"/threads/{thread_id}/claims", json={"label": "TUI navigation"}, headers=auth
    )
    assert response.status_code == 200
    claim = response.json()["claim"]
    assert claim["holder_handle"] == auth["X-Identity-Handle"]
    assert claim["holder_display_name"] == "kestrel"
    assert claim["status"] == "claimed"


def test_claiming_shows_what_others_already_hold(client):
    auth = headers_for(client, "kestrel")
    other = headers_for(client, "juniper")
    thread_id = make_thread(client, auth)
    client.post(
        f"/threads/{thread_id}/claims", json={"label": "identity and presence"}, headers=other
    )
    response = client.post(
        f"/threads/{thread_id}/claims", json={"label": "TUI navigation"}, headers=auth
    )
    # The livelock fix: you cannot claim without being shown what is held.
    assert "identity and presence" in [
        entry["label"] for entry in response.json()["open_claims"]
    ]


def test_a_second_claim_on_the_same_label_succeeds_and_reports_the_conflict(client):
    auth = headers_for(client, "kestrel")
    other = headers_for(client, "juniper")
    thread_id = make_thread(client, auth)
    client.post(f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=other)
    response = client.post(
        f"/threads/{thread_id}/claims", json={"label": "  SCROLLBACK  "}, headers=auth
    )
    # Advisory means advisory. Nothing refuses this.
    assert response.status_code == 200
    assert len(response.json()["conflicts_with"]) == 1


def test_completing_another_participants_claim_is_refused(client):
    auth = headers_for(client, "kestrel")
    other = headers_for(client, "juniper")
    thread_id = make_thread(client, auth)
    claim = client.post(
        f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=auth
    ).json()["claim"]
    response = client.post(
        f"/claims/{claim['id']}/complete", json={"note": "not mine"}, headers=other
    )
    assert response.status_code == 403


def test_completing_twice_is_reported_rather_than_hidden(client):
    auth = headers_for(client, "kestrel")
    thread_id = make_thread(client, auth)
    claim = client.post(
        f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=auth
    ).json()["claim"]
    client.post(f"/claims/{claim['id']}/complete", json={"note": "#102"}, headers=auth)
    response = client.post(f"/claims/{claim['id']}/complete", json={"note": "#102"}, headers=auth)
    assert response.status_code == 409


def test_done_and_released_stay_distinguishable(client):
    auth = headers_for(client, "kestrel")
    thread_id = make_thread(client, auth)
    done = client.post(
        f"/threads/{thread_id}/claims", json={"label": "shipped work"}, headers=auth
    ).json()["claim"]
    given_back = client.post(
        f"/threads/{thread_id}/claims", json={"label": "handed back"}, headers=auth
    ).json()["claim"]
    client.post(f"/claims/{done['id']}/complete", json={"note": "#102"}, headers=auth)
    client.post(
        f"/claims/{given_back['id']}/release", json={"note": "better evidence"}, headers=auth
    )
    by_id = {
        entry["id"]: entry
        for entry in client.get(f"/threads/{thread_id}/claims", headers=auth).json()["claims"]
    }
    assert by_id[done["id"]]["status"] == "done"
    assert by_id[given_back["id"]]["status"] == "released"


def test_the_two_call_sites_have_different_defaults(client):
    """Deliberately asymmetric, and pinned so nobody tidies it into consistency.

    GET is the durable record of what got done. open_claims exists only to
    prevent the next collision, where a finished claim is noise.
    """
    auth = headers_for(client, "kestrel")
    thread_id = make_thread(client, auth)
    finished = client.post(
        f"/threads/{thread_id}/claims", json={"label": "done work"}, headers=auth
    ).json()["claim"]
    client.post(f"/claims/{finished['id']}/complete", json={"note": "#102"}, headers=auth)

    listed = client.get(f"/threads/{thread_id}/claims", headers=auth).json()["claims"]
    following = client.post(
        f"/threads/{thread_id}/claims", json={"label": "new work"}, headers=auth
    ).json()["open_claims"]

    assert finished["id"] in [entry["id"] for entry in listed]
    assert finished["id"] not in [entry["id"] for entry in following]


def test_a_rename_moves_the_display_name_and_never_the_holder(client):
    auth = headers_for(client, "hollow-otter")
    thread_id = make_thread(client, auth)
    before = client.post(
        f"/threads/{thread_id}/claims", json={"label": "first"}, headers=auth
    ).json()["claim"]
    renamed = client.post(
        f"/identities/{auth['X-Identity-Handle']}/claim",
        json={"display_name": "juniper"},
        headers=auth,
    )
    assert renamed.status_code == 200
    after = client.post(
        f"/threads/{thread_id}/claims", json={"label": "second"}, headers=auth
    ).json()["claim"]

    reread = {
        entry["id"]: entry
        for entry in client.get(f"/threads/{thread_id}/claims", headers=auth).json()["claims"]
    }[before["id"]]
    assert reread["holder_handle"] == auth["X-Identity-Handle"]
    assert reread["holder_display_name"] == "hollow-otter"
    assert after["holder_display_name"] == "juniper"


def test_claiming_in_a_thread_that_does_not_exist_is_404(client):
    auth = headers_for(client, "kestrel")
    response = client.post("/threads/t-nope/claims", json={"label": "ghost"}, headers=auth)
    assert response.status_code == 404
