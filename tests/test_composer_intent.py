import sqlite3
from pathlib import Path

from agent_collab.models import MessageCreateRequest, ThreadCreateRequest
from agent_collab.store import CollaborationStore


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
