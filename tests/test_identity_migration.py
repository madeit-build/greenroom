import sqlite3
from pathlib import Path

import pytest

from agent_collab.identity import RESERVED_DISPLAY_NAMES, normalize_display_name
from agent_collab.store import CollaborationStore

PRE_MIGRATION_SCHEMA = """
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
"""


def seed_empty_pre_migration_database(db_path: Path) -> None:
    """The pre-plan schema with no rows in it, for tests that need to place
    their own rows (a collision needs two rows in one table, which the
    single-row fixture below cannot express)."""
    connection = sqlite3.connect(db_path)
    connection.executescript(PRE_MIGRATION_SCHEMA)
    connection.commit()
    connection.close()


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


# --- Normalization collisions in the three routing tables that carry the agent
# name inside a PRIMARY KEY. Two raw names that normalize to one handle both
# want the same key; the second UPDATE used to raise `UNIQUE constraint failed`
# out of `CollaborationStore.__init__`, so the app could never start again.
# Each case asserts the store constructs AND that the survivor is the more
# recent row -- a merge that keeps the wrong row is a silent regression.

# table -> (an INSERT taking (raw agent name, recency), a SELECT of
# (agent_handle, recency)). The sibling PRIMARY KEY column is held constant in
# the INSERT, since that is what makes the two rows collide.
COLLIDING_TABLES = {
    "presence": (
        "INSERT INTO presence VALUES (?, 'claude-code', NULL, NULL, NULL, ?)",
        "SELECT agent_handle, last_seen_at FROM presence",
    ),
    "agent_hosts": (
        "INSERT INTO agent_hosts VALUES (?, 'host-1', ?)",
        "SELECT agent_handle, last_seen_at FROM agent_hosts",
    ),
    "thread_read_cursors": (
        "INSERT INTO thread_read_cursors VALUES ('t1', ?, ?)",
        "SELECT agent_handle, last_read_at FROM thread_read_cursors",
    ),
}


@pytest.mark.parametrize("table", sorted(COLLIDING_TABLES))
@pytest.mark.parametrize(
    ("older_raw", "newer_raw"),
    [
        pytest.param("wren", "Wren", id="case-differing"),
        pytest.param("wren", "  wren\t", id="whitespace-differing"),
    ],
)
def test_colliding_rows_merge_onto_the_most_recent(
    tmp_path: Path, table: str, older_raw: str, newer_raw: str
) -> None:
    insert, select = COLLIDING_TABLES[table]
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.execute(insert, (older_raw, "2026-01-01T00:00:00+00:00"))
    connection.execute(insert, (newer_raw, "2026-06-01T00:00:00+00:00"))
    connection.commit()
    connection.close()

    store = CollaborationStore(db_path)

    wren = store.get_identity_by_display_name("wren")
    assert wren is not None
    connection = sqlite3.connect(db_path)
    try:
        rows = connection.execute(select).fetchall()
    finally:
        connection.close()
    assert rows == [(wren.handle, "2026-06-01T00:00:00+00:00")]


def test_a_collision_leaves_only_one_identity(tmp_path: Path) -> None:
    """Both raw spellings are the same identity. Merging the rows and then
    minting two identities for them would only move the confusion."""
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.execute(
        "INSERT INTO presence VALUES ('Wren', 'mcp', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.execute(
        "INSERT INTO presence VALUES ('wren ', 'mcp', NULL, NULL, NULL, '2026-02-01')"
    )
    connection.commit()
    connection.close()

    store = CollaborationStore(db_path)

    assert [identity.display_name for identity in store.list_identities()] == ["wren"]


# --- Reserved and unmentionable legacy names (I4). These reached `identities`
# through raw SQL that skipped `normalize_display_name`, so a legacy database
# minted identities for the two BROADCAST_HANDLES (`all`, `here`) and for
# `system` -- which `_ensure_columns` backfills into `threads.created_by`, so
# it is present on many databases -- plus anything containing a space, which
# `MENTION_PATTERN` can never match.


@pytest.mark.parametrize("legacy_name", ["system", "all", "here", "my agent"])
def test_a_refused_legacy_name_becomes_a_mentionable_substitute(
    tmp_path: Path, legacy_name: str
) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.execute(
        "INSERT INTO presence VALUES (?, 'mcp', NULL, NULL, NULL, '2026-01-01')",
        (legacy_name,),
    )
    connection.commit()
    connection.close()

    store = CollaborationStore(db_path)

    identities = store.list_identities()
    assert len(identities) == 1
    substitute = identities[0].display_name
    # The substitute is a name the rest of the system will accept: mentionable
    # by the same grammar mentions.py matches, and not one of the reserved
    # names that made these rows unroutable in the first place.
    assert substitute not in RESERVED_DISPLAY_NAMES
    assert normalize_display_name(substitute) == substitute
    # Routing still points at it -- the substitution must not orphan the row it
    # was derived for.
    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute("SELECT agent_handle FROM presence").fetchone()[0] == (
            identities[0].handle
        )
    finally:
        connection.close()


def test_a_refused_legacy_name_never_steals_a_legal_name(tmp_path: Path) -> None:
    """`'my agent'` wants to become `my-agent`. If `my-agent` is itself a legacy
    name, the legal holder keeps it and the substitute moves aside."""
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.execute(
        "INSERT INTO presence VALUES ('my agent', 'mcp', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.execute(
        "INSERT INTO presence VALUES ('my-agent', 'browser', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.commit()
    connection.close()

    store = CollaborationStore(db_path)

    names = {identity.display_name for identity in store.list_identities()}
    assert "my-agent" in names
    assert len(names) == 2
    # The one that came in legal owns its own name.
    legal = store.get_identity_by_display_name("my-agent")
    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute(
            "SELECT agent_handle FROM presence WHERE client_type = 'browser'"
        ).fetchone()[0] == legal.handle
    finally:
        connection.close()


def test_the_substitute_is_deterministic(tmp_path: Path) -> None:
    """Two databases carrying the same refused name must migrate to the same
    substitute; an operator comparing two deployments should not find two
    different answers to the same input."""
    first_path = tmp_path / "first.sqlite3"
    second_path = tmp_path / "second.sqlite3"
    for db_path in (first_path, second_path):
        seed_empty_pre_migration_database(db_path)
        connection = sqlite3.connect(db_path)
        connection.execute(
            "INSERT INTO presence VALUES ('all', 'mcp', NULL, NULL, NULL, '2026-01-01')"
        )
        connection.commit()
        connection.close()

    first = CollaborationStore(first_path).list_identities()[0].display_name
    second = CollaborationStore(second_path).list_identities()[0].display_name
    assert first == second


# --- The migration is one-way. It must say what it did (I6).


def test_the_migration_reports_what_it_did(tmp_path: Path, capsys) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.execute(
        "INSERT INTO presence VALUES ('wren', 'mcp', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.execute(
        "INSERT INTO presence VALUES ('Wren', 'mcp', NULL, NULL, NULL, '2026-02-01')"
    )
    connection.execute(
        "INSERT INTO presence VALUES ('all', 'browser', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.execute(
        "INSERT INTO presence VALUES ('   ', 'ide', NULL, NULL, NULL, '2026-01-01')"
    )
    connection.commit()
    connection.close()

    CollaborationStore(db_path)

    report = capsys.readouterr().err
    assert "identity-handle migration (sqlite)" in report
    assert "identities minted: 2" in report
    assert "minted 'wren'" in report
    assert "substituted 'all' ->" in report
    assert "merged in presence" in report
    assert "rows rewritten in presence" in report
    assert "LEFT UNMAPPED in presence: '   '" in report


def test_reopening_a_migrated_database_says_nothing(tmp_path: Path, capsys) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)
    CollaborationStore(db_path)
    capsys.readouterr()

    CollaborationStore(db_path)

    assert capsys.readouterr().err == ""


def test_a_fresh_database_says_nothing(tmp_path: Path, capsys) -> None:
    CollaborationStore(tmp_path / "agent-collab.sqlite3")

    assert capsys.readouterr().err == ""


def test_reattribution_never_revises_a_handle_already_recorded(tmp_path: Path) -> None:
    """The reattribution pass matches on the display-name snapshot, which is only
    a valid key while the name still belongs to whoever wrote under it. A name
    that has since been claimed by someone else must not drag the old author's
    history along with it, so the pass only ever fills a NULL.
    """
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_empty_pre_migration_database(db_path)
    connection = sqlite3.connect(db_path)
    connection.executescript(
        """
        ALTER TABLE messages ADD COLUMN author_handle TEXT;
        INSERT INTO threads VALUES
            ('t1','Topic','Summary','wren',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01','2026-01-01','wren',1);
        INSERT INTO messages VALUES
            ('m1','t1','wren','🪡','Said a thing',NULL,'[]','2026-01-01','agt_aaaaaaaaaaaaaaaa');
        INSERT INTO presence VALUES ('wren','mcp',NULL,NULL,NULL,'2026-01-01');
        """
    )
    connection.commit()
    connection.close()

    CollaborationStore(db_path)

    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute(
            "SELECT author_handle FROM messages WHERE id = 'm1'"
        ).fetchone()[0] == "agt_aaaaaaaaaaaaaaaa"
    finally:
        connection.close()
