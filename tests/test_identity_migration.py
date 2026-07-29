import sqlite3
from pathlib import Path

from agent_collab.store import CollaborationStore


def seed_pre_migration_database(db_path: Path) -> None:
    """Build a database in the shape that shipped before this plan."""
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
        CREATE TABLE presence (
            agent_name TEXT NOT NULL, client_type TEXT NOT NULL, avatar TEXT,
            current_repo TEXT, current_branch TEXT, last_seen_at TEXT NOT NULL,
            PRIMARY KEY(agent_name, client_type)
        );
        CREATE TABLE agent_hosts (
            agent_name TEXT NOT NULL, host_id TEXT NOT NULL,
            last_seen_at TEXT NOT NULL, PRIMARY KEY(agent_name, host_id)
        );
        CREATE TABLE thread_read_cursors (
            thread_id TEXT NOT NULL, agent_name TEXT NOT NULL,
            last_read_at TEXT NOT NULL, PRIMARY KEY(thread_id, agent_name)
        );
        CREATE TABLE agent_deliveries (
            id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, status TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE agent_attention (
            id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, created_at TEXT NOT NULL
        );

        INSERT INTO threads VALUES
            ('t1','Topic','Summary','wren',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01','2026-01-01','wren',1);
        INSERT INTO messages VALUES
            ('m1','t1','wren','🪡','Said a thing',NULL,'[]','2026-01-01');
        INSERT INTO presence VALUES ('wren','mcp','🪡',NULL,NULL,'2026-01-01');
        INSERT INTO agent_hosts VALUES ('wren','host-1','2026-01-01');
        INSERT INTO thread_read_cursors VALUES ('t1','dex','2026-01-01');
        INSERT INTO agent_deliveries VALUES ('d1','dex','pending','2026-01-01');
        INSERT INTO agent_attention VALUES ('a1','dex','2026-01-01');
        """
    )
    connection.commit()
    connection.close()


def column_names(db_path: Path, table: str) -> set[str]:
    connection = sqlite3.connect(db_path)
    try:
        return {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
    finally:
        connection.close()


def test_migration_renames_every_routing_column(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    for table in (
        "presence",
        "agent_hosts",
        "thread_read_cursors",
        "agent_deliveries",
        "agent_attention",
    ):
        columns = column_names(db_path, table)
        assert "agent_handle" in columns, table
        assert "agent_name" not in columns, table


def test_migration_adds_handles_beside_the_display_snapshots(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    message_columns = column_names(db_path, "messages")
    assert {"author", "author_avatar", "author_handle"} <= message_columns
    thread_columns = column_names(db_path, "threads")
    assert {"last_message_author", "last_message_author_handle"} <= thread_columns


def test_migration_mints_one_identity_per_pre_existing_name(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    store = CollaborationStore(db_path)

    assert {identity.display_name for identity in store.list_identities()} == {"wren", "dex"}
    for identity in store.list_identities():
        assert identity.handle.startswith("agt_")


def test_migration_rewrites_rows_to_the_right_handle(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    store = CollaborationStore(db_path)
    wren = store.get_identity_by_display_name("wren")
    dex = store.get_identity_by_display_name("dex")

    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute("SELECT agent_handle FROM presence").fetchone()[0] == wren.handle
        assert connection.execute("SELECT agent_handle FROM agent_hosts").fetchone()[0] == wren.handle
        assert connection.execute(
            "SELECT agent_handle FROM thread_read_cursors"
        ).fetchone()[0] == dex.handle
        assert connection.execute(
            "SELECT agent_handle FROM agent_deliveries"
        ).fetchone()[0] == dex.handle
        assert connection.execute(
            "SELECT agent_handle FROM agent_attention"
        ).fetchone()[0] == dex.handle
        assert connection.execute("SELECT author_handle FROM messages").fetchone()[0] == wren.handle
        assert connection.execute(
            "SELECT last_message_author_handle FROM threads"
        ).fetchone()[0] == wren.handle
    finally:
        connection.close()


def test_the_display_snapshot_is_left_exactly_as_written(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    connection = sqlite3.connect(db_path)
    try:
        author, avatar = connection.execute(
            "SELECT author, author_avatar FROM messages WHERE id = 'm1'"
        ).fetchone()
    finally:
        connection.close()
    assert author == "wren"
    assert avatar == "🪡"


def snapshot_migrated_state(db_path: Path) -> dict[str, object]:
    """Every row the migration could plausibly touch a second time, ordered
    deterministically so two snapshots can be compared for byte-for-byte
    equality."""
    connection = sqlite3.connect(db_path)
    try:
        return {
            "presence": connection.execute(
                "SELECT * FROM presence ORDER BY agent_handle, client_type"
            ).fetchall(),
            "agent_hosts": connection.execute(
                "SELECT * FROM agent_hosts ORDER BY agent_handle, host_id"
            ).fetchall(),
            "thread_read_cursors": connection.execute(
                "SELECT * FROM thread_read_cursors ORDER BY thread_id, agent_handle"
            ).fetchall(),
            "agent_deliveries": connection.execute(
                "SELECT * FROM agent_deliveries ORDER BY id"
            ).fetchall(),
            "agent_attention": connection.execute(
                "SELECT * FROM agent_attention ORDER BY id"
            ).fetchall(),
            "messages": connection.execute("SELECT * FROM messages ORDER BY id").fetchall(),
            "identity_count": connection.execute("SELECT COUNT(*) FROM identities").fetchone()[0],
        }
    finally:
        connection.close()


def test_migration_is_idempotent(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)
    first = snapshot_migrated_state(db_path)

    CollaborationStore(db_path)
    second = snapshot_migrated_state(db_path)

    assert first == second


def seed_pre_migration_database_with_agent_name(db_path: Path, raw_name: str) -> None:
    """A minimal pre-migration database with a single presence row under a
    caller-supplied raw `agent_name`, to exercise the raw-value matching the
    migration relies on: names that SQL's `LOWER(TRIM(...))` and Python's
    `.strip().lower()` disagree about.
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
        CREATE TABLE presence (
            agent_name TEXT NOT NULL, client_type TEXT NOT NULL, avatar TEXT,
            current_repo TEXT, current_branch TEXT, last_seen_at TEXT NOT NULL,
            PRIMARY KEY(agent_name, client_type)
        );
        """
    )
    connection.execute(
        "INSERT INTO presence VALUES (?, 'mcp', NULL, NULL, NULL, '2026-01-01')",
        (raw_name,),
    )
    connection.commit()
    connection.close()


def test_migration_maps_a_non_ascii_uppercase_name_end_to_end(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database_with_agent_name(db_path, "Émile")

    store = CollaborationStore(db_path)

    identity = store.get_identity_by_display_name("émile")
    assert identity is not None

    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute("SELECT agent_handle FROM presence").fetchone()[0] == identity.handle
    finally:
        connection.close()


def test_migration_maps_a_name_with_trailing_whitespace(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database_with_agent_name(db_path, "wren\n")

    store = CollaborationStore(db_path)

    identity = store.get_identity_by_display_name("wren")
    assert identity is not None

    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute("SELECT agent_handle FROM presence").fetchone()[0] == identity.handle
    finally:
        connection.close()


def test_migration_mints_an_identity_for_a_thread_creator_with_no_other_trace(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    connection = sqlite3.connect(db_path)
    connection.execute(
        """
        INSERT INTO threads VALUES
            ('t2','Other topic','Other summary','opener',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01',NULL,NULL,0)
        """
    )
    connection.commit()
    connection.close()

    store = CollaborationStore(db_path)

    assert store.get_identity_by_display_name("opener") is not None
