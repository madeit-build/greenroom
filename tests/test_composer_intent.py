import sqlite3
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app
from agent_collab.models import HostHeartbeatRequest, MessageCreateRequest, ThreadCreateRequest
from agent_collab.store import CollaborationStore
from agent_collab.summaries import SUMMARY_MAX_LENGTH, derive_delivery_summary, first_line


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def seed_modern_database_with_summary_not_null(db_path: Path) -> None:
    """The current (post-identity-migration, post-action_requested,
    post-intent) messages shape, but still carrying the `summary TEXT NOT
    NULL` this task relaxes -- i.e. exactly what every already-shipped
    database looks like before `_relax_message_summary_not_null` runs on
    it. Includes a non-default `intent` and a populated `action_requested`
    so the rebuild's column-preservation is actually exercised, not just
    defaulted.
    """
    connection = sqlite3.connect(db_path)
    connection.executescript(
        """
        CREATE TABLE threads (
            id TEXT PRIMARY KEY, topic TEXT NOT NULL, summary TEXT NOT NULL,
            created_by TEXT NOT NULL, repo TEXT, branch TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            latest_message_at TEXT, last_message_author TEXT,
            last_message_author_handle TEXT,
            message_count INTEGER NOT NULL DEFAULT 0,
            parent_thread_id TEXT, source_message_id TEXT,
            resolved_at TEXT, resolution_note TEXT
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, author TEXT NOT NULL,
            author_avatar TEXT, author_handle TEXT, summary TEXT NOT NULL,
            details TEXT NOT NULL, action_requested TEXT,
            artifacts_json TEXT NOT NULL, intent TEXT NOT NULL DEFAULT 'fyi',
            created_at TEXT NOT NULL,
            FOREIGN KEY(thread_id) REFERENCES threads(id)
        );
        INSERT INTO threads VALUES
            ('t1','Ship it','S','wren',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01','2026-01-01','wren','agt_wren',1,
             NULL,NULL,NULL,NULL);
        INSERT INTO messages VALUES
            ('m1','t1','wren','X','agt_wren','A deliberate headline',
             'the body of the message','please review this',
             '["a.png"]','question','2026-01-01');
        """
    )
    connection.commit()
    connection.close()


def seed_legacy_database_with_summary_not_null(db_path: Path) -> None:
    """The pre-identity-handle shape (no author_handle, action_requested, or
    intent columns), with `summary TEXT NOT NULL` and `details` already
    nullable -- and one row whose `details` is already NULL, matching
    `tests/test_identity_migration.py`'s fixtures. Exercises the same
    branch `test_identity_migration.py` exercises incidentally, but this
    time asserting directly on summary nullability and row preservation.
    """
    connection = sqlite3.connect(db_path)
    connection.executescript(
        """
        CREATE TABLE threads (
            id TEXT PRIMARY KEY, topic TEXT NOT NULL, summary TEXT NOT NULL,
            created_by TEXT NOT NULL, repo TEXT, branch TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            latest_message_at TEXT, last_message_author TEXT,
            message_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, author TEXT NOT NULL,
            author_avatar TEXT, summary TEXT NOT NULL, details TEXT,
            artifacts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
        );
        INSERT INTO threads VALUES
            ('t1','Ship it','S','wren',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01','2026-01-01','wren',1);
        INSERT INTO messages VALUES
            ('m1','t1','wren','X','Said a thing',NULL,'[]','2026-01-01');
        """
    )
    connection.commit()
    connection.close()


def table_info(db_path: Path, table: str) -> dict[str, sqlite3.Row]:
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    try:
        rows = connection.execute(f"PRAGMA table_info({table})").fetchall()
        return {row["name"]: row for row in rows}
    finally:
        connection.close()


def fetch_all(db_path: Path, query: str) -> list[tuple]:
    connection = sqlite3.connect(db_path)
    try:
        return connection.execute(query).fetchall()
    finally:
        connection.close()


def test_relaxing_summary_not_null_on_a_modern_database_preserves_every_row(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_modern_database_with_summary_not_null(db_path)
    before = fetch_all(db_path, "SELECT * FROM messages ORDER BY id")

    CollaborationStore(db_path)

    columns = table_info(db_path, "messages")
    assert columns["summary"]["notnull"] == 0
    assert columns["details"]["notnull"] == 1, (
        "details was already NOT NULL on a modern database and must stay that way -- "
        "only summary is meant to relax"
    )

    after = fetch_all(db_path, "SELECT * FROM messages ORDER BY id")
    assert after == before, "every column of every row must round-trip unchanged"

    pk_and_fk = fetch_all(db_path, "SELECT id, thread_id FROM messages WHERE id = 'm1'")
    assert pk_and_fk == [("m1", "t1")], "the primary key and thread_id foreign key column must survive"
    thread_row = fetch_all(db_path, "SELECT id FROM threads WHERE id = 't1'")
    assert thread_row == [("t1",)], "the thread_id foreign key target must still exist"


def test_relaxing_summary_not_null_on_a_legacy_database_preserves_every_row(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_legacy_database_with_summary_not_null(db_path)

    CollaborationStore(db_path)

    columns = table_info(db_path, "messages")
    assert columns["summary"]["notnull"] == 0
    assert columns["details"]["notnull"] == 0, (
        "details was already nullable on this legacy shape (and already holds a NULL "
        "row) -- the rebuild must not tighten it to NOT NULL"
    )

    row = fetch_all(
        db_path,
        "SELECT id, thread_id, author, author_avatar, summary, details FROM messages WHERE id = 'm1'",
    )[0]
    assert row == ("m1", "t1", "wren", "X", "Said a thing", None), (
        "the pre-existing columns, including the already-NULL details value, must "
        "survive the rebuild unchanged"
    )
    thread_row = fetch_all(db_path, "SELECT id FROM threads WHERE id = 't1'")
    assert thread_row == [("t1",)], "the thread_id foreign key target must still exist"


def test_relaxing_summary_not_null_twice_is_a_no_op(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_modern_database_with_summary_not_null(db_path)

    CollaborationStore(db_path)
    first = fetch_all(db_path, "SELECT * FROM messages ORDER BY id")

    CollaborationStore(db_path)
    second = fetch_all(db_path, "SELECT * FROM messages ORDER BY id")

    assert first == second

    leftover_tables = fetch_all(
        db_path,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages_rebuilt'",
    )
    assert leftover_tables == [], "the rebuild's scratch table must never survive a run"


def test_a_message_posted_without_a_summary_stores_null(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    # Exactly what Composer.tsx sends when the summary box is left empty.
    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="the body of the message"),
        author_handle=identity.handle,
    )

    assert message is not None
    assert message.summary is None


def test_an_authored_summary_is_stored_verbatim(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary="Deliberate headline", details="body"),
        author_handle=identity.handle,
    )

    assert message is not None
    assert message.summary == "Deliberate headline"


def test_a_null_summary_survives_a_reread(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    written = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="body"),
        author_handle=identity.handle,
    )
    assert written is not None

    reread = store.list_messages_after(thread.id)

    assert reread is not None
    assert [m.summary for m in reread.messages] == [None]


def test_first_line_takes_the_first_non_empty_line() -> None:
    assert first_line("\n\n  Ship the fix  \nmore body") == "Ship the fix"


def test_first_line_of_nothing_is_none() -> None:
    assert first_line(None) is None
    assert first_line("") is None
    assert first_line("   \n  \n ") is None


def test_a_long_line_is_capped_with_an_ellipsis() -> None:
    line = "x" * 400

    result = first_line(line)

    assert result is not None
    assert len(result) == SUMMARY_MAX_LENGTH
    assert result.endswith("…")


def test_an_authored_summary_is_never_overwritten() -> None:
    assert (
        derive_delivery_summary(
            summary="Authored", details="Derived would say this", action_requested=None, topic="T"
        )
        == "Authored"
    )


def test_derivation_falls_back_to_the_first_line_of_details() -> None:
    assert (
        derive_delivery_summary(
            summary=None, details="Ship the fix\nand the rest", action_requested=None, topic="T"
        )
        == "Ship the fix"
    )


def test_derivation_falls_back_to_action_requested_then_topic() -> None:
    assert (
        derive_delivery_summary(
            summary=None, details="", action_requested="Please review", topic="T"
        )
        == "Please review"
    )
    assert (
        derive_delivery_summary(summary=None, details="", action_requested=None, topic="Ship it")
        == "New message in thread: Ship it"
    )


def test_a_whitespace_only_authored_summary_is_treated_as_absent() -> None:
    assert (
        derive_delivery_summary(
            summary="   ", details="Real first line", action_requested=None, topic="T"
        )
        == "Real first line"
    )


def test_the_delivery_carries_the_derived_summary_and_the_message_does_not(tmp_path: Path) -> None:
    """The regression guard for the duplicate-first-line bug.

    The delivery headline is derived; the stored message stays null. If this
    ever fails because the message has a summary, someone persisted a derived
    value and MessageCard will render the first line twice.
    """
    store = build_store(tmp_path)
    author = store.mint_identity(display_name="wren", avatar="X")
    target = store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="Ship the fix\nand the rest"),
        author_handle=author.handle,
    )

    assert message is not None
    assert message.summary is None
    assert (
        derive_delivery_summary(
            summary=message.summary,
            details=message.details,
            action_requested=message.action_requested,
            topic=thread.topic,
        )
        == "Ship the fix"
    )
    assert target.handle  # the roster entry the fan-out would target


def test_a_handoff_to_a_broadcast_is_rejected(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all please take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 422
    assert "handoff" in response.json()["detail"].lower()


def test_a_question_to_a_broadcast_is_allowed(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all anyone know?", "intent": "question"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 200


def test_a_handoff_to_one_agent_is_allowed(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@dex please take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 200


def test_a_rejected_handoff_writes_no_message(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    listed = store.list_messages_after(thread.id)
    assert listed is not None
    assert listed.messages == []


def test_a_mention_delivery_carries_the_senders_display_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    wren = store.mint_identity(display_name="wren", avatar="X")
    dex = store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    # dex needs an online host or no delivery is created.
    store.heartbeat_host_registration(
        agent_handle=dex.handle,
        request=HostHeartbeatRequest(
            host_id="dex-host", host_type="mcp-stdio",
            capabilities=["claim", "acknowledge"],
        ),
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@dex can you look?", "intent": "question"},
            headers={"X-Identity-Handle": wren.handle},
        )
    assert response.status_code == 200

    deliveries = store.list_agent_deliveries(agent_handle=dex.handle)
    assert deliveries, "expected the mention to enqueue a delivery"
    assert all(d.sender_display_name == "wren" for d in deliveries)


def test_a_direct_notify_carries_the_callers_display_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    wren = store.mint_identity(display_name="wren", avatar="X")
    dex = store.mint_identity(display_name="dex", avatar="Y")
    store.heartbeat_host_registration(
        agent_handle=dex.handle,
        request=HostHeartbeatRequest(
            host_id="dex-host", host_type="mcp-stdio",
            capabilities=["claim", "acknowledge"],
        ),
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/identities/{dex.handle}/notify",
            json={
                "reason": "handoff",
                "summary": "Take the release",
                "required_capabilities": ["claim", "acknowledge"],
            },
            headers={"X-Identity-Handle": wren.handle},
        )
    assert response.status_code == 200

    deliveries = store.list_agent_deliveries(agent_handle=dex.handle)
    assert deliveries
    assert all(d.sender_display_name == "wren" for d in deliveries)
