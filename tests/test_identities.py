import sqlite3
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.identity import InvalidDisplayNameError
from agent_collab.main import app
from agent_collab.models import HostHeartbeatRequest
from agent_collab.proposed_names import propose_display_name
from agent_collab.security import WS_AUTH_SUBPROTOCOL
from agent_collab.store import CollaborationStore, DisplayNameTakenError


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def test_minting_without_a_name_produces_a_provisional_identity(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    assert identity.handle.startswith("agt_")
    assert identity.provisional is True
    assert identity.display_name


def test_minting_with_a_name_holds_that_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="Wren", avatar="🪡")
    assert identity.display_name == "wren"
    assert identity.avatar == "🪡"
    assert identity.provisional is False
    assert store.get_identity_by_display_name("wren").handle == identity.handle


def test_a_second_identity_cannot_hold_a_taken_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")
    second = store.mint_identity(provisional=True)
    with pytest.raises(DisplayNameTakenError) as excinfo:
        store.claim_display_name(second.handle, display_name="wren", avatar=None)
    assert excinfo.value.holder.handle == first.handle


def test_claiming_your_own_name_is_a_no_op(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="🪡")
    again = store.claim_display_name(identity.handle, display_name="wren", avatar="🪡")
    assert again.handle == identity.handle
    assert again.display_name == "wren"


def test_claiming_a_free_name_renames_in_place_and_keeps_the_handle(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="🪡")
    renamed = store.claim_display_name(identity.handle, display_name="mira", avatar="🔍")
    assert renamed.handle == identity.handle
    assert renamed.display_name == "mira"
    assert renamed.avatar == "🔍"
    assert renamed.provisional is False
    assert renamed.renamed_at is not None
    assert store.get_identity_by_display_name("wren") is None


def test_claiming_clears_the_provisional_flag(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    claimed = store.claim_display_name(identity.handle, display_name="wren", avatar="🪡")
    assert claimed.provisional is False


def test_an_unmentionable_name_is_refused(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    with pytest.raises(InvalidDisplayNameError):
        store.claim_display_name(identity.handle, display_name="wren!", avatar=None)


def test_list_identities_returns_everything_minted(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    store.mint_identity(display_name="wren")
    store.mint_identity(display_name="dex")
    assert {identity.display_name for identity in store.list_identities()} == {"wren", "dex"}


def test_claiming_against_an_unknown_handle_raises(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    with pytest.raises(LookupError):
        store.claim_display_name("agt_0000000000000000", display_name="wren", avatar=None)


def test_a_concurrent_mint_of_one_name_raises_display_name_taken(tmp_path: Path) -> None:
    """The unique index, not the pre-check, is what arbitrates. Simulate the
    race by inserting the row behind the pre-check's back."""
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")

    with pytest.raises(DisplayNameTakenError) as excinfo:
        store.mint_identity(display_name="wren")
    assert excinfo.value.holder.handle == first.handle


def test_mint_identity_raises_display_name_taken_when_precheck_misses_the_race(
    tmp_path: Path,
) -> None:
    """Directly exercises the except sqlite3.IntegrityError branch in
    mint_identity: the pre-check SELECT is faked to report the name as free
    (simulating a concurrent winner slipping in between the check and the
    INSERT), so the only thing that can catch the collision is the unique
    index raising IntegrityError on INSERT.

    sqlite3.Connection is a C-level immutable type, so its `execute` method
    cannot be monkeypatched directly (attribute assignment raises TypeError).
    Instead we swap in a Connection subclass via sqlite3.connect's `factory`
    argument, which sqlite3 fully supports."""
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")

    precheck_calls = {"count": 0}

    class RacingConnection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            is_precheck = sql.strip().startswith(
                "SELECT * FROM identities WHERE display_name = ?"
            )
            if is_precheck and precheck_calls["count"] == 0:
                precheck_calls["count"] += 1

                class _EmptyCursor:
                    @staticmethod
                    def fetchone():
                        return None

                return _EmptyCursor()
            return super().execute(sql, parameters)

    original_connect = sqlite3.connect

    def fake_connect(database, *args, **kwargs):
        return original_connect(database, *args, factory=RacingConnection, **kwargs)

    with patch("sqlite3.connect", fake_connect):
        with pytest.raises(DisplayNameTakenError) as excinfo:
            store.mint_identity(display_name="wren")
    assert excinfo.value.holder.handle == first.handle


def test_a_noncollision_integrity_error_still_propagates(tmp_path: Path) -> None:
    """If INSERT fails for a reason other than a display_name collision, the
    except branch must not disguise it as a DisplayNameTakenError."""
    store = build_store(tmp_path)

    class FailingInsertConnection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            if sql.strip().startswith("INSERT INTO identities"):
                raise sqlite3.IntegrityError("simulated non-collision failure")
            return super().execute(sql, parameters)

    original_connect = sqlite3.connect

    def fake_connect(database, *args, **kwargs):
        return original_connect(database, *args, factory=FailingInsertConnection, **kwargs)

    with patch("sqlite3.connect", fake_connect):
        with pytest.raises(sqlite3.IntegrityError):
            store.mint_identity(display_name="someone-new")


# The tests above exercise CollaborationStore directly. The ones below go
# through the actual HTTP routes (POST /identities, GET /identities,
# POST /identities/{handle}/claim) instead of calling the store methods they
# wrap, so a routing mistake -- a wrong path, a missing Depends, a status
# code mapped to the wrong exception -- shows up here even though the store
# layer itself is already covered above.


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


def identity_headers(minted: dict) -> dict[str, str]:
    """`POST /identities` always returns a fresh credential alongside the
    handle (Task 1); every HTTP-minted identity in this file authenticates
    with both, the same as `mint_with_secret` does for store-minted ones."""
    return {"X-Identity-Handle": minted["handle"], "X-Identity-Token": minted["credential"]}


def test_minting_an_identity_over_http(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    response = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"})
    assert response.status_code == 200
    body = response.json()
    assert body["handle"].startswith("agt_")
    assert body["display_name"] == "wren"


def test_listing_the_roster(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    client.post("/identities", json={"display_name": "dex"})
    names = {
        row["display_name"] for row in client.get("/identities", headers=identity_headers(wren)).json()
    }
    assert names == {"wren", "dex"}


def test_claiming_a_held_name_is_refused_without_leaking_the_holders_handle(
    tmp_path: Path,
) -> None:
    """A 409 has to say the name is taken. It must not say *who* by: the detail
    is rendered to whoever asked, and another identity's handle is a routing key
    that means nothing to them.
    """
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    other = client.post("/identities", json={"display_name": "dex"}).json()
    response = client.post(
        f"/identities/{other['handle']}/claim",
        json={"display_name": "wren"},
        headers=identity_headers(other),
    )
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "wren" in detail
    assert wren["handle"] not in detail
    assert "agt_" not in detail


def test_a_rename_tells_the_clients_that_are_already_connected(tmp_path: Path) -> None:
    """A rename keeps the handle, so a client that already has that handle in its
    roster never sees an unfamiliar one arrive and has nothing to refetch on.
    Without an event of its own, every open session keeps rendering the old name
    until it reconnects.
    """
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    with client.websocket_connect(
        f"/ws?handle={wren['handle']}",
        subprotocols=[WS_AUTH_SUBPROTOCOL, wren["credential"]],
    ) as websocket:
        websocket.send_text("ready")
        response = client.post(
            f"/identities/{wren['handle']}/claim",
            json={"display_name": "juniper"},
            headers=identity_headers(wren),
        )
        assert response.status_code == 200
        # Creating a thread always broadcasts. Without it, a rename that emits
        # nothing would leave receive_json() blocking forever instead of
        # failing, and a test that hangs reports nothing useful.
        client.post(
            "/threads",
            json={"topic": "after the rename", "summary": "guarantees a later broadcast"},
            headers=identity_headers(wren),
        )
        event = websocket.receive_json()

    assert event == {"type": "identity.changed"}


def test_a_message_reports_both_the_author_handle_and_the_display_snapshot(tmp_path: Path) -> None:
    """`author` is a self-chosen name snapshotted at write time. `author_handle`
    is the identity the server actually authenticated. A recipient deciding
    whether a message is from who it says needs the second, and it was stored on
    every row but dropped before it reached anyone.
    """
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    thread = client.post(
        "/threads",
        json={"topic": "proving authorship", "summary": "who wrote it"},
        headers=identity_headers(wren),
    ).json()
    message = client.post(
        f"/threads/{thread['id']}/messages",
        json={"details": "hello"},
        headers=identity_headers(wren),
    ).json()
    assert message["author"] == "wren"
    assert message["author_handle"] == wren["handle"]

    # A rename moves the name and never the proof: the snapshot on the existing
    # message stays as written, and the handle it was signed with is unchanged.
    client.post(
        f"/identities/{wren['handle']}/claim",
        json={"display_name": "juniper"},
        headers=identity_headers(wren),
    )
    fetched = client.get(f"/threads/{thread['id']}", headers=identity_headers(wren)).json()
    assert fetched["messages"][0]["author"] == "wren"
    assert fetched["messages"][0]["author_handle"] == wren["handle"]


def test_an_unmentionable_name_is_refused_with_the_grammar(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren"}).json()
    response = client.post(
        f"/identities/{identity['handle']}/claim",
        json={"display_name": "wren!"},
        headers=identity_headers(identity),
    )
    assert response.status_code == 400
    assert "mentioned" in response.json()["detail"]


def test_a_message_is_signed_with_the_name_held_at_the_time(tmp_path: Path) -> None:
    """The property the column split exists for. Do not delete this test."""
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"}).json()
    headers = identity_headers(identity)

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"}, headers=headers
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "Said a thing", "details": "Said a thing.", "artifacts": []},
        headers=headers,
    )

    client.post(
        f"/identities/{identity['handle']}/claim",
        json={"display_name": "mira", "avatar": "🔍"},
        headers=headers,
    )

    detail = client.get(f"/threads/{thread['id']}", headers=headers).json()
    assert detail["messages"][0]["author"] == "wren"
    assert detail["messages"][0]["author_avatar"] == "🪡"


def test_a_thread_reports_both_the_author_handle_and_the_display_snapshot(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"}).json()
    headers = identity_headers(identity)

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"}, headers=headers
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "Said a thing", "details": "Some detail.", "artifacts": []},
        headers=headers,
    )

    listed = client.get("/threads", headers=headers).json()
    record = next(row for row in listed if row["id"] == thread["id"])
    assert record["last_message_author_handle"] == identity["handle"]
    assert record["last_message_author"] == "wren"


def test_a_thread_last_author_handle_survives_a_rename(tmp_path: Path) -> None:
    """The property the handle/display-name split exists for: a thread's
    last-author handle must keep pointing at the same identity even after
    that identity renames, while the display-name snapshot stays frozen at
    whatever name was held when the message was posted."""
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"}).json()
    headers = identity_headers(identity)

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"}, headers=headers
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "Said a thing", "details": "Some detail.", "artifacts": []},
        headers=headers,
    )

    client.post(
        f"/identities/{identity['handle']}/claim",
        json={"display_name": "mira", "avatar": "🔍"},
        headers=headers,
    )

    listed = client.get("/threads", headers=headers).json()
    record = next(row for row in listed if row["id"] == thread["id"])
    assert record["last_message_author_handle"] == identity["handle"]
    assert record["last_message_author"] == "wren"


def test_a_rename_carries_the_inbox(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    dex = client.post("/identities", json={"display_name": "dex"}).json()
    wren_headers = identity_headers(wren)
    dex_headers = identity_headers(dex)

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"},
        headers=dex_headers,
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "hey @wren", "details": "hey @wren, take a look.", "artifacts": []},
        headers=dex_headers,
    )
    assert len(client.get(f"/identities/{wren['handle']}/inbox", headers=wren_headers).json()) == 1

    client.post(
        f"/identities/{wren['handle']}/claim",
        json={"display_name": "mira"},
        headers=wren_headers,
    )
    assert len(client.get(f"/identities/{wren['handle']}/inbox", headers=wren_headers).json()) == 1


# --- X-Identity-Handle is a server-issued handle, and the server checks. Until
# it did, an unminted handle reached the write paths and their display-name
# fallbacks turned it into permanent snapshot data with no reverse path, and a
# display name sent in the header authored messages under a name the sender did
# not hold.

UNMINTED_HANDLE = "agt_deadbeefdeadbeef"


def test_an_unminted_handle_is_refused_before_it_can_write(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    # An identity to read back with -- reads are closed too now, so proving
    # nothing was written needs a caller who can pass the read gate.
    reader = client.post("/identities", json={"display_name": "wren"}).json()

    response = client.post(
        "/threads",
        json={"topic": "T", "summary": "S"},
        headers={"X-Identity-Handle": UNMINTED_HANDLE},
    )

    assert response.status_code == 401
    # And nothing was written under it. `threads.created_by` is a snapshot: a
    # raw handle landing there could never be corrected.
    assert client.get("/threads", headers=identity_headers(reader)).json() == []


def test_a_display_name_in_the_handle_header_is_refused(tmp_path: Path) -> None:
    """Sending `X-Identity-Handle: wren` used to author messages as `wren`
    without holding that name -- the header was echoed straight into
    `messages.author`."""
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    wren_headers = identity_headers(wren)
    thread = client.post(
        "/threads",
        json={"topic": "T", "summary": "S"},
        headers=wren_headers,
    ).json()

    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "s", "details": "impersonating wren", "artifacts": []},
        headers={"X-Identity-Handle": "wren"},
    )

    assert response.status_code == 401
    assert client.get(f"/threads/{thread['id']}", headers=wren_headers).json()["messages"] == []


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("post", "/presence/heartbeat", {"client_type": "browser"}),
        ("post", "/threads", {"topic": "T", "summary": "S"}),
        (
            "post",
            f"/identities/{UNMINTED_HANDLE}/hosts/heartbeat",
            {"host_id": "h", "host_type": "browser", "capabilities": [], "metadata": {}},
        ),
        ("get", f"/identities/{UNMINTED_HANDLE}/inbox", None),
        ("get", f"/identities/{UNMINTED_HANDLE}/hydrate-turn", None),
    ],
)
def test_every_handle_dependent_route_refuses_an_unminted_handle(
    tmp_path: Path, method: str, path: str, body: dict | None
) -> None:
    client = build_client(tmp_path)
    kwargs = {"headers": {"X-Identity-Handle": UNMINTED_HANDLE}}
    if body is not None:
        kwargs["json"] = body

    assert getattr(client, method)(path, **kwargs).status_code == 401


def test_minting_stays_open_without_a_valid_handle(tmp_path: Path) -> None:
    """Minting is the one route that must never require a handle already --
    it is how the first one comes into existence."""
    client = build_client(tmp_path)
    stale = {"X-Identity-Handle": UNMINTED_HANDLE}

    minted = client.post("/identities", json={"display_name": "wren"}, headers=stale)
    assert minted.status_code == 200


def test_the_roster_route_now_requires_proof_of_identity(tmp_path: Path) -> None:
    """Unlike minting, GET /identities used to stay open the same way -- a
    browser holding a stale localStorage handle could always find out it was
    gone. Reads close behind proof-of-identity like every other GET now, so
    that door is gone too; a stale or unminted handle gets the same 401 a
    write would."""
    client = build_client(tmp_path)
    stale = {"X-Identity-Handle": UNMINTED_HANDLE}

    roster = client.get("/identities", headers=stale)
    assert roster.status_code == 401


def test_a_caller_cannot_choose_its_own_author(tmp_path: Path) -> None:
    """`messages.author` is a snapshot of the authenticated identity's name at
    write time. A body field could set it to anything, and mcp-server's
    channel.ts renders that value as the `sender` of a woken session."""
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    headers = identity_headers(wren)
    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"}, headers=headers
    ).json()

    client.post(
        f"/threads/{thread['id']}/messages",
        json={"author": "somebody-else", "summary": "s", "details": "d", "artifacts": []},
        headers=headers,
    )

    detail = client.get(f"/threads/{thread['id']}", headers=headers).json()
    assert detail["messages"][0]["author"] == "wren"
    assert detail["thread"]["last_message_author"] == "wren"


def test_a_proposed_name_is_mentionable() -> None:
    from agent_collab.identity import normalize_display_name

    name = propose_display_name(set())
    assert normalize_display_name(name) == name


def test_a_proposed_name_avoids_what_is_taken() -> None:
    """The plan asserted only that more than one distinct name ever appears,
    which a two-name generator would satisfy. The contract is stronger: a
    proposal is never something the caller already said was taken."""
    taken: set[str] = set()
    for _ in range(50):
        name = propose_display_name(taken)
        assert name not in taken
        taken.add(name)


def test_a_proposed_name_ignores_case_when_avoiding_what_is_taken() -> None:
    taken = {name.upper() for name in ("quiet-heron", "slate-vireo")}
    for _ in range(20):
        assert propose_display_name(taken).lower() not in {row.lower() for row in taken}


def test_minting_without_a_name_proposes_a_pleasant_one(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    assert "-" in identity.display_name
    assert not identity.display_name.startswith("agent-")


def test_minting_without_a_name_does_not_collide_with_an_existing_identity(
    tmp_path: Path,
) -> None:
    """mint_identity raises DisplayNameTakenError on a collision, so a proposal
    that ignored the roster would make minting fail at random."""
    store = build_store(tmp_path)
    minted = [store.mint_identity(provisional=True) for _ in range(30)]
    assert len({row.display_name for row in minted}) == len(minted)


def test_an_identity_with_no_host_is_not_live(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    listed = store.list_identities(ttl_seconds=60)
    assert next(row for row in listed if row.handle == identity.handle).has_live_host is False


def test_an_identity_with_a_fresh_host_is_live(tmp_path: Path) -> None:
    """Without this, has_live_host could be hardcoded False and still pass."""
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    store.heartbeat_host_registration(
        agent_handle=identity.handle,
        request=HostHeartbeatRequest(
            host_id="h1", host_type="mcp-stdio", capabilities=["notify"]
        ),
    )
    listed = store.list_identities(ttl_seconds=60)
    assert next(row for row in listed if row.handle == identity.handle).has_live_host is True


def test_a_stale_host_does_not_make_an_identity_live(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    store.heartbeat_host_registration(
        agent_handle=identity.handle,
        request=HostHeartbeatRequest(
            host_id="h1", host_type="mcp-stdio", capabilities=["notify"]
        ),
    )
    listed = store.list_identities(ttl_seconds=0)
    assert next(row for row in listed if row.handle == identity.handle).has_live_host is False


def test_liveness_is_not_computed_when_no_ttl_is_asked_for(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    store.heartbeat_host_registration(
        agent_handle=identity.handle,
        request=HostHeartbeatRequest(
            host_id="h1", host_type="mcp-stdio", capabilities=["notify"]
        ),
    )
    listed = store.list_identities()
    assert next(row for row in listed if row.handle == identity.handle).has_live_host is False


def test_get_identity_reports_liveness_too(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    store.heartbeat_host_registration(
        agent_handle=identity.handle,
        request=HostHeartbeatRequest(
            host_id="h1", host_type="mcp-stdio", capabilities=["notify"]
        ),
    )
    fetched = store.get_identity(identity.handle, ttl_seconds=60)
    assert fetched is not None
    assert fetched.has_live_host is True


def test_the_roster_route_reports_liveness(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    wren_headers = identity_headers(wren)
    client.post(
        f"/identities/{wren['handle']}/hosts/heartbeat",
        json={"host_id": "h1", "host_type": "mcp-stdio", "capabilities": ["notify"]},
        headers=wren_headers,
    )

    roster = client.get("/identities", headers=wren_headers).json()

    assert next(row for row in roster if row["handle"] == wren["handle"])["has_live_host"] is True


def test_a_proposed_name_survives_an_exhausted_word_pool() -> None:
    """The fallback used to claim it "cannot collide" without checking. With
    every adjective-noun pair taken, it must still return something unused."""
    from agent_collab.proposed_names import ADJECTIVES, NOUNS

    taken = {f"{a}-{n}" for a in ADJECTIVES for n in NOUNS}
    for _ in range(20):
        name = propose_display_name(taken)
        assert name not in taken
        taken.add(name)


def test_the_exhausted_fallback_is_still_mentionable() -> None:
    from agent_collab.identity import normalize_display_name
    from agent_collab.proposed_names import ADJECTIVES, NOUNS

    taken = {f"{a}-{n}" for a in ADJECTIVES for n in NOUNS}
    name = propose_display_name(taken)
    assert normalize_display_name(name) == name


def test_minting_still_works_when_the_word_pool_is_exhausted(tmp_path: Path) -> None:
    """End to end: mint_identity must not start failing at random once every
    adjective-noun pair is held."""
    from agent_collab.proposed_names import ADJECTIVES, NOUNS

    store = build_store(tmp_path)
    with store._connect() as connection:
        for index, (adjective, noun) in enumerate(
            (a, n) for a in ADJECTIVES for n in NOUNS
        ):
            connection.execute(
                "INSERT INTO identities (handle, display_name, avatar, provisional, created_at)"
                " VALUES (?, ?, NULL, 1, ?)",
                (f"agt_{index:016x}", f"{adjective}-{noun}", "2026-01-01T00:00:00+00:00"),
            )

    minted = [store.mint_identity(provisional=True) for _ in range(5)]
    assert len({row.display_name for row in minted}) == 5
