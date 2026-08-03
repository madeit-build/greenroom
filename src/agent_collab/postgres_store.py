import json
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from agent_collab import credentials
from agent_collab.constants import (
    CLAIM_STATUS_CLAIMED,
    DELIVERY_STATUS_PENDING,
    HOST_STATUS_OFFLINE,
    HOST_STATUS_ONLINE,
    THREAD_STATUS_OPEN,
)
from agent_collab.models import (
    ClaimCreateRequest,
    ClaimRecord,
    ClaimStatus,
    AgentAttentionRecord,
    AgentDeliveryRecord,
    HostHeartbeatRequest,
    HostRegistrationRecord,
    HydratedTurnResponse,
    IdentityRecord,
    MessageCreateRequest,
    MessageAuthor,
    MessageRecord,
    NotifyAgentPlan,
    NotifyAgentRequest,
    PresenceHeartbeatRequest,
    PresenceRecord,
    ResolveThreadRequest,
    ThreadCreateRequest,
    ThreadDetail,
    ThreadLineage,
    ThreadLineageEntry,
    ThreadMessagesAfterResponse,
    ThreadReadCursorRecord,
    ThreadRecord,
    default_avatar_for_agent,
)
from agent_collab.host_contracts import host_supports_required_capabilities, select_notification_hosts
from agent_collab.identity import (
    InvalidDisplayNameError,
    legacy_name_substitute,
    new_handle,
    normalize_avatar,
    normalize_display_name,
)
from agent_collab.mentions import extract_explicit_mentions, resolve_attention_targets
from agent_collab.proposed_names import propose_display_name
from agent_collab.store import (
    CollaborationStore,
    DisplayNameTakenError,
    IdentityIsLiveError,
    InvalidThreadReferenceError,
    MigrationReport,
    ThreadAlreadyDecidedError,
    _MISSING_IDENTITY,
    _MissingIdentitySentinel,
)

# Floor for a NULL recency value while merging rows that collide under name
# normalization. Aware, because the columns it stands in for are TIMESTAMPTZ.
_RECENCY_FLOOR = datetime.min.replace(tzinfo=UTC)


class PostgresCollaborationStore:
    def __init__(self, database_url: str) -> None:
        self._database_url = database_url
        self._initialize()

    def _connect(self):
        return psycopg.connect(self._database_url, row_factory=dict_row)

    # Routing tables carry the handle; display tables carry a snapshot plus a
    # handle beside it. Guarded on column presence so reopening a migrated
    # database is a no-op.
    _ROUTING_TABLES = (
        "presence",
        "agent_hosts",
        "thread_read_cursors",
        "agent_deliveries",
        "agent_attention",
    )

    # Mirrors the SQLite store's `_PK_ROUTING_TABLES`; see the full rationale
    # there. Normalization is many-to-one, so two raw names that differ only in
    # case or surrounding whitespace both want the same (handle, sibling) key
    # and the second UPDATE would raise a unique-violation that aborts
    # `__init__` for good. Maps table -> (the other PRIMARY KEY columns, the
    # recency column). `agent_deliveries` and `agent_attention` are keyed on
    # `id`, so a plain rewrite there cannot collide.
    _PK_ROUTING_TABLES: dict[str, tuple[tuple[str, ...], str]] = {
        "presence": (("client_type",), "last_seen_at"),
        "agent_hosts": (("host_id",), "last_seen_at"),
        "thread_read_cursors": (("thread_id",), "last_read_at"),
    }

    def _initialize(self) -> None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                # Tables are created first, using the final (post-migration)
                # column names throughout. `_migrate_to_identity_handles` then
                # runs before any index is created: on a fresh database every
                # routing table already has `agent_handle` and the migration
                # is a no-op; on a database carrying the old `agent_name`
                # shape, this is the step that renames the column before an
                # index tries to reference it.
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS threads (
                        id TEXT PRIMARY KEY,
                        topic TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        created_by TEXT NOT NULL,
                        repo TEXT,
                        branch TEXT,
                        tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                        status TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL,
                        updated_at TIMESTAMPTZ NOT NULL,
                        latest_message_at TIMESTAMPTZ,
                        last_message_author TEXT,
                        last_message_author_handle TEXT,
                        message_count INTEGER NOT NULL DEFAULT 0,
                        parent_thread_id TEXT REFERENCES threads(id),
                        source_message_id TEXT,
                        resolved_at TIMESTAMPTZ,
                        resolution_note TEXT
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS messages (
                        id TEXT PRIMARY KEY,
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        author TEXT NOT NULL,
                        author_avatar TEXT,
                        author_handle TEXT,
                        summary TEXT,
                        details TEXT NOT NULL,
                        action_requested TEXT,
                        artifacts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                        intent TEXT NOT NULL DEFAULT 'fyi',
                        created_at TIMESTAMPTZ NOT NULL
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS claims (
                        id TEXT PRIMARY KEY,
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        holder_handle TEXT NOT NULL,
                        holder_display_name TEXT NOT NULL,
                        label TEXT NOT NULL,
                        source_message_id TEXT,
                        status TEXT NOT NULL DEFAULT 'claimed',
                        note TEXT,
                        created_at TIMESTAMPTZ NOT NULL,
                        updated_at TIMESTAMPTZ NOT NULL
                    )
                    """
                )
                cursor.execute(
                    "CREATE INDEX IF NOT EXISTS claims_thread_idx ON claims(thread_id, status)"
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS thread_read_cursors (
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        agent_handle TEXT NOT NULL,
                        last_read_message_id TEXT,
                        last_read_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY(thread_id, agent_handle)
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS presence (
                        agent_handle TEXT NOT NULL,
                        client_type TEXT NOT NULL,
                        current_repo TEXT,
                        current_branch TEXT,
                        avatar TEXT,
                        last_seen_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY(agent_handle, client_type)
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS agent_hosts (
                        agent_handle TEXT NOT NULL,
                        host_id TEXT NOT NULL,
                        host_type TEXT NOT NULL,
                        display_name TEXT,
                        capabilities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                        metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
                        priority INTEGER NOT NULL DEFAULT 100,
                        last_seen_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY(agent_handle, host_id)
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS agent_deliveries (
                        id TEXT PRIMARY KEY,
                        agent_handle TEXT NOT NULL,
                        host_id TEXT NOT NULL,
                        host_type TEXT NOT NULL,
                        reason TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        details TEXT,
                        action_requested TEXT,
                        thread_id TEXT,
                        message_id TEXT,
                        thread_url TEXT,
                        required_capabilities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                        intent TEXT NOT NULL DEFAULT 'fyi',
                        status TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL,
                        claimed_at TIMESTAMPTZ,
                        acknowledged_at TIMESTAMPTZ,
                        sender_display_name TEXT
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS agent_attention (
                        id TEXT PRIMARY KEY,
                        agent_handle TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        message_id TEXT NOT NULL,
                        reason TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL,
                        acknowledged_at TIMESTAMPTZ,
                        cleared_at TIMESTAMPTZ
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS identities (
                        handle TEXT PRIMARY KEY,
                        display_name TEXT NOT NULL,
                        avatar TEXT,
                        provisional BOOLEAN NOT NULL DEFAULT FALSE,
                        created_at TEXT NOT NULL,
                        renamed_at TEXT,
                        last_seen_slot TEXT,
                        credential_hash TEXT
                    )
                    """
                )
                # This depends on nothing the migration does (only the table
                # above), and it must exist before `_migrate_to_identity_handles`
                # runs: without it, two processes racing to migrate the same
                # legacy database could both insert the same display_name,
                # leaving duplicate rows that permanently break every future
                # INSERT INTO identities with an unrecoverable IntegrityError.
                cursor.execute(
                    """
                    CREATE UNIQUE INDEX IF NOT EXISTS identities_display_name
                    ON identities(display_name)
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE agent_deliveries
                    ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE messages
                    ADD COLUMN IF NOT EXISTS author_avatar TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE messages
                    ADD COLUMN IF NOT EXISTS intent TEXT NOT NULL DEFAULT 'fyi'
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE agent_deliveries
                    ADD COLUMN IF NOT EXISTS intent TEXT NOT NULL DEFAULT 'fyi'
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE agent_deliveries
                    ADD COLUMN IF NOT EXISTS sender_display_name TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE threads
                    ADD COLUMN IF NOT EXISTS parent_thread_id TEXT REFERENCES threads(id)
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE threads
                    ADD COLUMN IF NOT EXISTS source_message_id TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE threads
                    ADD COLUMN IF NOT EXISTS last_message_author TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE threads
                    ADD COLUMN IF NOT EXISTS decision_message_id TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE threads
                    ADD COLUMN IF NOT EXISTS decided_by TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE identities
                    ADD COLUMN IF NOT EXISTS credential_hash TEXT
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE messages ALTER COLUMN summary DROP NOT NULL
                    """
                )

                self._migrate_to_identity_handles(cursor)
                # Independent of the legacy migration above, which guards on
                # column presence and therefore early-returns forever once a
                # database has been migrated once. A message written by an
                # add_message that predates the write-both-columns fix
                # (anything between Task 4 adding the columns and Task 6
                # populating them) left author_handle /
                # last_message_author_handle NULL, and the legacy migration
                # would never see it again. Unlike the SQLite mirror, this
                # store only runs its setup once at construction (there is no
                # per-request `_ensure_columns` re-entry point here), so the
                # backfill runs once here, right alongside the migration it
                # complements.
                self._backfill_author_handles(cursor)

                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS messages_thread_created_idx
                    ON messages(thread_id, created_at)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS threads_status_updated_idx
                    ON threads(status, updated_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS threads_repo_branch_updated_idx
                    ON threads(repo, branch, updated_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                    ON thread_read_cursors(agent_handle, last_read_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS presence_last_seen_idx
                    ON presence(last_seen_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS agent_hosts_last_seen_idx
                    ON agent_hosts(agent_handle, last_seen_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS agent_deliveries_agent_status_idx
                    ON agent_deliveries(agent_handle, status, created_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS agent_attention_agent_pending_idx
                    ON agent_attention(agent_handle, created_at DESC)
                    """
                )
            connection.commit()

    def _merge_normalization_collisions(
        self,
        cursor: psycopg.Cursor[Any],
        table: str,
        handle_by_name: dict[str, str],
        report: MigrationReport,
    ) -> None:
        """Mirror of the SQLite store's `_merge_normalization_collisions`.
        Collapses rows that would collide on `table`'s PRIMARY KEY once every
        raw agent name has been rewritten to its handle, keeping the most
        recent. Rows are read out in full before the first DELETE, because this
        shares one cursor with the rest of the migration.
        """
        siblings, recency = self._PK_ROUTING_TABLES[table]
        selected = ", ".join(("agent_name", *siblings, recency))
        cursor.execute(f"SELECT {selected} FROM {table}")
        groups: dict[tuple[Any, ...], list[tuple[str, Any]]] = {}
        for row in cursor.fetchall():
            raw = row["agent_name"]
            if not raw:
                continue
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            key = (handle, *(row[column] for column in siblings))
            groups.setdefault(key, []).append((raw, row[recency]))
        where = " AND ".join(("agent_name = %s", *(f"{column} = %s" for column in siblings)))
        for key, members in groups.items():
            if len(members) < 2:
                continue
            # Most recent wins, with the raw name breaking a tie so the survivor
            # is a property of the data rather than of the scan order. These
            # recency columns are TIMESTAMPTZ (unlike SQLite's TEXT), so a
            # missing value is floored to an aware minimum rather than to the
            # empty string -- datetimes and strings do not compare.
            members.sort(
                key=lambda member: (
                    member[1] if member[1] is not None else _RECENCY_FLOOR,
                    member[0],
                ),
                reverse=True,
            )
            kept = members[0][0]
            for dropped, _ in members[1:]:
                cursor.execute(f"DELETE FROM {table} WHERE {where}", (dropped, *key[1:]))
                report.merged_row(table, dropped, kept)

    def _migrate_to_identity_handles(self, cursor: psycopg.Cursor[Any]) -> None:
        def columns(table: str) -> set[str]:
            # Scoped to the search path. `information_schema.columns` spans
            # every schema this role can see, so without this any *other*
            # schema holding a table named `messages`, `presence`, `threads`
            # (etc.) made `needs_routing` spuriously true on an
            # already-migrated database: the early return below was skipped and
            # `ALTER TABLE ... RENAME COLUMN agent_name` raised UndefinedColumn
            # on every single boot.
            cursor.execute(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_name = %s AND table_schema = ANY (current_schemas(false))
                """,
                (table,),
            )
            return {row["column_name"] for row in cursor.fetchall()}

        needs_routing = any("agent_name" in columns(table) for table in self._ROUTING_TABLES)
        message_columns = columns("messages")
        thread_columns = columns("threads")
        if (
            not needs_routing
            and "author_handle" in message_columns
            and "last_message_author_handle" in thread_columns
        ):
            return

        # Collect every name the old schema knows, before anything is renamed.
        # `created_by` and `decided_by` are display snapshots too, like
        # `last_message_author`: an agent that only ever opened or decided a
        # thread still needs an identity minted for it, even though neither
        # column has a handle column of its own to rewrite into.
        names: set[str] = set()
        for table in self._ROUTING_TABLES:
            if "agent_name" in columns(table):
                cursor.execute(f"SELECT DISTINCT agent_name FROM {table}")
                names.update(
                    row["agent_name"].strip().lower() for row in cursor.fetchall() if row["agent_name"]
                )
        cursor.execute("SELECT DISTINCT author FROM messages")
        names.update(row["author"].strip().lower() for row in cursor.fetchall() if row["author"])
        cursor.execute("SELECT DISTINCT last_message_author FROM threads")
        names.update(
            row["last_message_author"].strip().lower()
            for row in cursor.fetchall()
            if row["last_message_author"]
        )
        cursor.execute("SELECT DISTINCT created_by FROM threads")
        names.update(row["created_by"].strip().lower() for row in cursor.fetchall() if row["created_by"])
        cursor.execute("SELECT DISTINCT decided_by FROM threads")
        names.update(row["decided_by"].strip().lower() for row in cursor.fetchall() if row["decided_by"])
        names.discard("")

        report = MigrationReport("postgres")

        # See the SQLite mirror for the full rationale: `normalize_display_name`
        # is the only door a name may enter the system through, and inserting
        # collected names as raw SQL minted identities for `system`, `all`,
        # `here`, and names containing spaces -- all unaddressable, unclaimable,
        # and unrenameable, and the broadcast pair collected attention rows
        # nobody could drain.
        cursor.execute("SELECT display_name, handle FROM identities")
        existing_handle_by_display_name: dict[str, str] = {
            row["display_name"]: row["handle"] for row in cursor.fetchall()
        }
        taken = set(existing_handle_by_display_name)
        display_name_for: dict[str, str] = {}
        refused: list[str] = []
        for name in sorted(names):
            try:
                display_name_for[name] = normalize_display_name(name)
            except InvalidDisplayNameError:
                refused.append(name)
                continue
            taken.add(display_name_for[name])
        # Substitutes are derived in a second pass so that a legal legacy name
        # never loses its own name to a substitute derived from an illegal one.
        for name in refused:
            substitute = legacy_name_substitute(name, taken)
            display_name_for[name] = substitute
            taken.add(substitute)
            report.substituted.append((name, substitute))

        handle_by_name: dict[str, str] = {}
        now = datetime.now(UTC).isoformat()
        for name in sorted(names):
            display_name = display_name_for[name]
            existing_handle = existing_handle_by_display_name.get(display_name)
            if existing_handle is not None:
                handle_by_name[name] = existing_handle
                continue
            handle = new_handle()
            cursor.execute(
                """
                INSERT INTO identities
                    (handle, display_name, avatar, provisional, created_at)
                VALUES (%s, %s, NULL, %s, %s)
                """,
                (handle, display_name, False, now),
            )
            handle_by_name[name] = handle
            existing_handle_by_display_name[display_name] = handle
            report.minted.append(display_name)

        # Display snapshots gain a handle beside them. `author` and
        # `author_avatar` are never touched: they record what was rendered at
        # the time of writing, and a rename must not revise them.
        #
        # Rewrites below match on the RAW value, not on `LOWER(TRIM(...))` in
        # SQL: SQLite's `LOWER()` is ASCII-only (`LOWER('Émile')` stays
        # `'Émile'`) while Python's `.lower()` is not, Postgres's `LOWER()`
        # IS locale-aware (so the two stores would silently disagree with
        # each other on identical data), and SQL `TRIM` strips only U+0020
        # while Python's `.strip()` also strips `\t\n\r\f\v`. Normalizing
        # once in Python and matching the raw value avoids all of that —
        # do not "simplify" this back to a SQL-side `LOWER(TRIM(...))`
        # comparison.
        if "author_handle" not in message_columns:
            cursor.execute("ALTER TABLE messages ADD COLUMN author_handle TEXT")
        if "last_message_author_handle" not in thread_columns:
            cursor.execute("ALTER TABLE threads ADD COLUMN last_message_author_handle TEXT")
        cursor.execute("SELECT DISTINCT author FROM messages")
        raw_authors = [row["author"] for row in cursor.fetchall() if row["author"]]
        # `AND author_handle IS NULL` is load-bearing, not defensive.
        # Reattribution by display name is only correct while a name still
        # belongs to whoever wrote under it: if `agt_A` held `wren`, renamed
        # away, and `agt_B` later claimed `wren`, a second run of a bare
        # `WHERE author = 'wren'` would hand `agt_A`'s history to `agt_B`,
        # violating the invariant this whole migration exists to establish.
        # Until the schema-scoped `columns()` above, a stray same-named table in
        # another schema was enough to trigger exactly that second run.
        for raw in raw_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                report.could_not_map("messages", raw)
                continue
            cursor.execute(
                "UPDATE messages SET author_handle = %s WHERE author = %s AND author_handle IS NULL",
                (handle, raw),
            )
            report.rewrote("messages", cursor.rowcount)
        cursor.execute("SELECT DISTINCT last_message_author FROM threads")
        raw_last_message_authors = [
            row["last_message_author"] for row in cursor.fetchall() if row["last_message_author"]
        ]
        for raw in raw_last_message_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                report.could_not_map("threads", raw)
                continue
            cursor.execute(
                """
                UPDATE threads SET last_message_author_handle = %s
                WHERE last_message_author = %s AND last_message_author_handle IS NULL
                """,
                (handle, raw),
            )
            report.rewrote("threads", cursor.rowcount)

        # Routing tables are rewritten in place, then the column is renamed.
        for table in self._ROUTING_TABLES:
            if "agent_name" not in columns(table):
                continue
            if table in self._PK_ROUTING_TABLES:
                self._merge_normalization_collisions(cursor, table, handle_by_name, report)
            cursor.execute(f"SELECT DISTINCT agent_name FROM {table}")
            raw_values = [row["agent_name"] for row in cursor.fetchall() if row["agent_name"]]
            for raw in raw_values:
                handle = handle_by_name.get(raw.strip().lower())
                if handle is None:
                    report.could_not_map(table, raw)
                    continue
                cursor.execute(
                    f"UPDATE {table} SET agent_name = %s WHERE agent_name = %s",
                    (handle, raw),
                )
                report.rewrote(table, cursor.rowcount)
            cursor.execute(f"ALTER TABLE {table} RENAME COLUMN agent_name TO agent_handle")

        report.emit()

    def _backfill_author_handles(self, cursor: psycopg.Cursor[Any]) -> None:
        """See the SQLite mirror's docstring for the full rationale. Matches on
        the raw `author` / `last_message_author` value normalized in Python —
        not a SQL-side `LOWER(TRIM(...))` — for the same reason
        `_migrate_to_identity_handles` does.
        """
        cursor.execute("SELECT display_name, handle FROM identities")
        identity_rows = cursor.fetchall()
        if not identity_rows:
            return
        handle_by_name = {row["display_name"]: row["handle"] for row in identity_rows}

        cursor.execute("SELECT DISTINCT author FROM messages WHERE author_handle IS NULL")
        raw_authors = [row["author"] for row in cursor.fetchall() if row["author"]]
        for raw in raw_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            cursor.execute(
                "UPDATE messages SET author_handle = %s WHERE author_handle IS NULL AND author = %s",
                (handle, raw),
            )

        cursor.execute(
            "SELECT DISTINCT last_message_author FROM threads WHERE last_message_author_handle IS NULL"
        )
        raw_last_message_authors = [
            row["last_message_author"] for row in cursor.fetchall() if row["last_message_author"]
        ]
        for raw in raw_last_message_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            cursor.execute(
                """
                UPDATE threads
                SET last_message_author_handle = %s
                WHERE last_message_author_handle IS NULL AND last_message_author = %s
                """,
                (handle, raw),
            )

    def create_thread(self, request: ThreadCreateRequest, *, created_by: MessageAuthor) -> ThreadRecord:
        now = datetime.now(UTC)
        normalized_parent_thread_id = request.parent_thread_id or None
        normalized_source_message_id = request.source_message_id or None
        record = ThreadRecord(
            id=str(uuid4()),
            topic=request.topic,
            summary=request.summary,
            created_by=created_by,
            repo=request.repo,
            branch=request.branch,
            tags=request.tags,
            status=THREAD_STATUS_OPEN,
            created_at=now,
            updated_at=now,
            last_message_author=None,
            parent_thread_id=normalized_parent_thread_id,
            source_message_id=normalized_source_message_id,
        )
        with self._connect() as connection:
            with connection.cursor() as cursor:
                self._validate_thread_references(
                    cursor,
                    parent_thread_id=normalized_parent_thread_id,
                    source_message_id=normalized_source_message_id,
                )
                cursor.execute(
                    """
                    INSERT INTO threads (
                        id, topic, summary, created_by, repo, branch, tags_json, status,
                        created_at, updated_at, latest_message_at, last_message_author, message_count,
                        parent_thread_id, source_message_id, resolved_at, resolution_note
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        record.id,
                        record.topic,
                        record.summary,
                        record.created_by,
                        record.repo,
                        record.branch,
                        json.dumps(record.tags),
                        record.status,
                        record.created_at,
                        record.updated_at,
                        record.latest_message_at,
                        record.last_message_author,
                        record.message_count,
                        record.parent_thread_id,
                        record.source_message_id,
                        record.resolved_at,
                        record.resolution_note,
                    ),
                )
            connection.commit()
        return record

    def list_threads(
        self,
        *,
        status: str | None = None,
        repo: str | None = None,
        branch: str | None = None,
        topic: str | None = None,
        limit: int = 100,
    ) -> list[ThreadRecord]:
        query = """
            SELECT
                threads.*,
                (
                    SELECT COALESCE(messages.summary, '') || CHR(10) || COALESCE(messages.details, '') || CHR(10) || COALESCE(messages.action_requested, '')
                    FROM messages
                    WHERE messages.thread_id = threads.id
                    ORDER BY messages.created_at DESC
                    LIMIT 1
                ) AS latest_message_text,
                EXISTS(
                    SELECT 1
                    FROM messages
                    WHERE messages.thread_id = threads.id
                      AND messages.action_requested IS NOT NULL
                      AND BTRIM(messages.action_requested) != ''
                ) AS has_action_requested
            FROM threads
        """
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = %s")
            params.append(status)
        if repo is not None:
            clauses.append("repo = %s")
            params.append(repo)
        if branch is not None:
            clauses.append("branch = %s")
            params.append(branch)
        if topic is not None:
            topic_like = f"%{topic.lower()}%"
            clauses.append(
                """
                (
                    LOWER(topic) LIKE %s
                    OR LOWER(COALESCE(summary, '')) LIKE %s
                    OR EXISTS(
                        SELECT 1
                        FROM messages
                        WHERE messages.thread_id = threads.id
                          AND (
                              LOWER(COALESCE(messages.summary, '')) LIKE %s
                              OR LOWER(COALESCE(messages.details, '')) LIKE %s
                              OR LOWER(COALESCE(messages.action_requested, '')) LIKE %s
                              OR LOWER(COALESCE(messages.artifacts_json::text, '')) LIKE %s
                          )
                    )
                )
                """
            )
            params.extend([topic_like, topic_like, topic_like, topic_like, topic_like, topic_like])
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY updated_at DESC LIMIT %s"
        params.append(max(1, min(limit, 200)))
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, params)
                rows = cursor.fetchall()
        return [self._row_to_thread(row) for row in rows]

    def get_thread(self, thread_id: str) -> ThreadRecord | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT
                        threads.*,
                        (
                            SELECT COALESCE(messages.summary, '') || CHR(10) || COALESCE(messages.details, '') || CHR(10) || COALESCE(messages.action_requested, '')
                            FROM messages
                            WHERE messages.thread_id = threads.id
                            ORDER BY messages.created_at DESC
                            LIMIT 1
                        ) AS latest_message_text,
                        EXISTS(
                            SELECT 1
                            FROM messages
                            WHERE messages.thread_id = threads.id
                              AND messages.action_requested IS NOT NULL
                              AND BTRIM(messages.action_requested) != ''
                        ) AS has_action_requested
                    FROM threads
                    WHERE id = %s
                    """,
                    (thread_id,),
                )
                row = cursor.fetchone()
        if row is None:
            return None
        return self._row_to_thread(row)

    def get_thread_detail(self, thread_id: str) -> ThreadDetail | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT
                        threads.*,
                        (
                            SELECT COALESCE(messages.summary, '') || CHR(10) || COALESCE(messages.details, '') || CHR(10) || COALESCE(messages.action_requested, '')
                            FROM messages
                            WHERE messages.thread_id = threads.id
                            ORDER BY messages.created_at DESC
                            LIMIT 1
                        ) AS latest_message_text,
                        EXISTS(
                            SELECT 1
                            FROM messages
                            WHERE messages.thread_id = threads.id
                              AND messages.action_requested IS NOT NULL
                              AND BTRIM(messages.action_requested) != ''
                        ) AS has_action_requested
                    FROM threads
                    WHERE id = %s
                    """,
                    (thread_id,),
                )
                thread_row = cursor.fetchone()
                if thread_row is None:
                    return None
                cursor.execute(
                    "SELECT * FROM messages WHERE thread_id = %s ORDER BY created_at ASC",
                    (thread_id,),
                )
                message_rows = cursor.fetchall()
        return ThreadDetail(
            thread=self._row_to_thread(thread_row),
            messages=[self._row_to_message(row) for row in message_rows],
        )

    def thread_lineage(self, thread_id: str) -> ThreadLineage | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                    " FROM threads WHERE id = %s",
                    (thread_id,),
                )
                current = cursor.fetchone()
                if current is None:
                    return None

                ancestors: list[ThreadLineageEntry] = []
                seen = {thread_id}
                walker = current
                while walker["parent_thread_id"]:
                    cursor.execute(
                        "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                        " FROM threads WHERE id = %s",
                        (walker["parent_thread_id"],),
                    )
                    parent = cursor.fetchone()
                    # A cycle is impossible through the UI, but a traversal that
                    # assumes so hangs the request rather than returning wrong data.
                    if parent is None or parent["id"] in seen:
                        break
                    seen.add(parent["id"])
                    ancestors.append(
                        ThreadLineageEntry(
                            id=parent["id"],
                            topic=parent["topic"],
                            status=parent["status"],
                            decision_message_id=parent["decision_message_id"],
                            supersedes=bool(
                                walker["source_message_id"]
                                and walker["source_message_id"] == parent["decision_message_id"]
                            ),
                        )
                    )
                    walker = parent
                ancestors.reverse()

                cursor.execute(
                    "SELECT id, topic, status, source_message_id, decision_message_id"
                    " FROM threads WHERE parent_thread_id = %s ORDER BY created_at",
                    (thread_id,),
                )
                child_rows = cursor.fetchall()
                children = [
                    ThreadLineageEntry(
                        id=row["id"],
                        topic=row["topic"],
                        status=row["status"],
                        decision_message_id=row["decision_message_id"],
                        supersedes=bool(
                            row["source_message_id"]
                            and row["source_message_id"] == current["decision_message_id"]
                        ),
                    )
                    for row in child_rows
                ]
        return ThreadLineage(ancestors=ancestors, children=children)

    def add_message(
        self,
        thread_id: str,
        request: MessageCreateRequest,
        *,
        author_handle: str,
    ) -> MessageRecord | None:
        now = datetime.now(UTC)
        identity = self.get_identity(author_handle)
        if identity is None:
            # See the SQLite mirror: no fallback to the handle itself. `author`
            # and `author_avatar` are write-time snapshots that are never
            # revised, so a raw `agt_...` written here is permanent and would
            # render verbatim everywhere a name is shown. Every HTTP path into
            # here resolves the handle first (main.py's resolve_identity_handle).
            raise LookupError(f"Unknown identity handle: {author_handle!r}")
        identity_display_name = identity.display_name
        identity_avatar = identity.avatar
        # The authenticated identity is the only source of authorship.
        effective_author = identity_display_name
        message = MessageRecord(
            id=str(uuid4()),
            thread_id=thread_id,
            author=effective_author,
            author_handle=author_handle,
            author_avatar=self._latest_avatar_for_agent(
                author_handle, fallback_avatar=identity_avatar, default_name=effective_author
            ),
            summary=request.summary,
            details=request.details,
            action_requested=request.action_requested,
            artifacts=request.artifacts,
            intent=request.intent,
            created_at=now,
        )
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE threads
                    SET updated_at = %s, latest_message_at = %s, last_message_author = %s,
                        last_message_author_handle = %s, message_count = message_count + 1
                    WHERE id = %s
                    """,
                    (now, now, effective_author, author_handle, thread_id),
                )
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute(
                    """
                    INSERT INTO messages (
                        id, thread_id, author, author_avatar, author_handle, summary, details, action_requested, artifacts_json, intent, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                    """,
                    (
                        message.id,
                        message.thread_id,
                        message.author,
                        message.author_avatar,
                        author_handle,
                        message.summary,
                        message.details,
                        message.action_requested,
                        json.dumps(message.artifacts),
                        message.intent,
                        message.created_at,
                    ),
                )
                self._create_attention_records(cursor, message=message, author_handle=author_handle)
            connection.commit()
        return message

    def resolve_thread(self, thread_id: str, request: ResolveThreadRequest) -> ThreadRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE threads
                    SET status = 'resolved', updated_at = %s, resolved_at = %s, resolution_note = %s
                    WHERE id = %s
                    RETURNING *
                    """,
                    (now, now, request.resolution_note, thread_id),
                )
                updated_row = cursor.fetchone()
                if updated_row is None:
                    connection.rollback()
                    return None
                cursor.execute(
                    """
                    UPDATE agent_attention
                    SET cleared_at = %s
                    WHERE thread_id = %s
                      AND cleared_at IS NULL
                    """,
                    (now, thread_id),
                )
                cursor.execute(
                    """
                    SELECT
                        threads.*,
                        EXISTS(
                            SELECT 1
                            FROM messages
                            WHERE messages.thread_id = threads.id
                              AND messages.action_requested IS NOT NULL
                              AND BTRIM(messages.action_requested) != ''
                        ) AS has_action_requested
                    FROM threads
                    WHERE id = %s
                    """,
                    (thread_id,),
                )
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_thread(row)

    def decide_thread(
        self,
        thread_id: str,
        *,
        message_id: str,
        decided_by: MessageAuthor,
    ) -> ThreadRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT decision_message_id FROM threads WHERE id = %s",
                    (thread_id,),
                )
                thread_row = cursor.fetchone()
                if thread_row is None:
                    connection.rollback()
                    return None
                if thread_row["decision_message_id"]:
                    connection.rollback()
                    raise ThreadAlreadyDecidedError("Thread is already decided.")
                cursor.execute(
                    "SELECT id FROM messages WHERE id = %s AND thread_id = %s",
                    (message_id, thread_id),
                )
                if cursor.fetchone() is None:
                    connection.rollback()
                    raise InvalidThreadReferenceError("message_id does not belong to this thread.")
                # The read above catches the common case, but only a conditional
                # write makes "locked is permanent" hold against a concurrent decide.
                cursor.execute(
                    """
                    UPDATE threads
                    SET status = 'resolved', updated_at = %s, resolved_at = %s,
                        decision_message_id = %s, decided_by = %s
                    WHERE id = %s AND decision_message_id IS NULL
                    RETURNING *
                    """,
                    (now, now, message_id, decided_by, thread_id),
                )
                if cursor.fetchone() is None:
                    connection.rollback()
                    raise ThreadAlreadyDecidedError("Thread is already decided.")
                cursor.execute(
                    """
                    UPDATE agent_attention
                    SET cleared_at = %s
                    WHERE thread_id = %s
                      AND cleared_at IS NULL
                    """,
                    (now, thread_id),
                )
                cursor.execute(
                    """
                    SELECT
                        threads.*,
                        EXISTS(
                            SELECT 1
                            FROM messages
                            WHERE messages.thread_id = threads.id
                              AND messages.action_requested IS NOT NULL
                              AND BTRIM(messages.action_requested) != ''
                        ) AS has_action_requested
                    FROM threads
                    WHERE id = %s
                    """,
                    (thread_id,),
                )
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_thread(row)

    def list_messages_after(
        self,
        thread_id: str,
        *,
        after: str | None = None,
        limit: int = 200,
    ) -> ThreadMessagesAfterResponse | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT id FROM threads WHERE id = %s", (thread_id,))
                if cursor.fetchone() is None:
                    return None
                params: list[Any] = [thread_id]
                query = "SELECT * FROM messages WHERE thread_id = %s"
                if after is not None:
                    cursor.execute(
                        "SELECT created_at FROM messages WHERE thread_id = %s AND id = %s",
                        (thread_id, after),
                    )
                    cursor_row = cursor.fetchone()
                    if cursor_row is None:
                        return None
                    query += " AND created_at > %s"
                    params.append(cursor_row["created_at"])
                query += " ORDER BY created_at ASC LIMIT %s"
                params.append(max(1, min(limit, 200)))
                cursor.execute(query, params)
                rows = cursor.fetchall()
        return ThreadMessagesAfterResponse(
            thread_id=thread_id,
            after=after,
            messages=[self._row_to_message(row) for row in rows],
        )

    def mark_thread_read(
        self,
        thread_id: str,
        *,
        agent_handle: str,
        last_read_message_id: str | None = None,
    ) -> ThreadReadCursorRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT id FROM threads WHERE id = %s", (thread_id,))
                if cursor.fetchone() is None:
                    return None
                effective_message_id = last_read_message_id
                if effective_message_id is None:
                    cursor.execute(
                        """
                        SELECT id
                        FROM messages
                        WHERE thread_id = %s
                        ORDER BY created_at DESC
                        LIMIT 1
                        """,
                        (thread_id,),
                    )
                    latest_row = cursor.fetchone()
                    effective_message_id = latest_row["id"] if latest_row is not None else None
                else:
                    cursor.execute(
                        "SELECT 1 FROM messages WHERE thread_id = %s AND id = %s",
                        (thread_id, effective_message_id),
                    )
                    if cursor.fetchone() is None:
                        return None
                cursor.execute(
                    """
                    INSERT INTO thread_read_cursors (thread_id, agent_handle, last_read_message_id, last_read_at)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (thread_id, agent_handle)
                    DO UPDATE SET
                        last_read_message_id = EXCLUDED.last_read_message_id,
                        last_read_at = EXCLUDED.last_read_at
                    """,
                    (thread_id, agent_handle, effective_message_id, now),
                )
            connection.commit()
        return ThreadReadCursorRecord(
            thread_id=thread_id,
            agent_handle=agent_handle,
            last_read_message_id=effective_message_id,
            last_read_at=now,
        )

    def heartbeat_presence(
        self,
        *,
        agent_handle: str,
        request: PresenceHeartbeatRequest,
    ) -> PresenceRecord:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO presence (agent_handle, client_type, current_repo, current_branch, avatar, last_seen_at)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT (agent_handle, client_type)
                    DO UPDATE SET
                        current_repo = EXCLUDED.current_repo,
                        current_branch = EXCLUDED.current_branch,
                        avatar = EXCLUDED.avatar,
                        last_seen_at = EXCLUDED.last_seen_at
                    """,
                    (
                        agent_handle,
                        request.client_type,
                        request.current_repo,
                        request.current_branch,
                        request.avatar,
                        now,
                    ),
                )
            connection.commit()
        return PresenceRecord(
            agent_handle=agent_handle,
            client_type=request.client_type,
            current_repo=request.current_repo,
            current_branch=request.current_branch,
            avatar=request.avatar,
            last_seen_at=now,
            status=HOST_STATUS_ONLINE,
        )

    def list_presence(self, *, ttl_seconds: int) -> list[PresenceRecord]:
        cutoff = datetime.now(UTC).timestamp() - ttl_seconds
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM presence ORDER BY agent_handle ASC, client_type ASC")
                rows = cursor.fetchall()
        return [self._row_to_presence(row, cutoff=cutoff) for row in rows]

    def list_agent_attention(self, *, agent_handle: str) -> list[AgentAttentionRecord]:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT
                        agent_attention.*,
                        threads.topic AS thread_topic,
                        threads.status AS thread_status,
                        threads.updated_at AS thread_updated_at,
                        messages.author AS message_author,
                        messages.summary AS message_summary,
                        messages.details AS message_details,
                        messages.action_requested AS message_action_requested,
                        messages.intent AS intent
                    FROM agent_attention
                    JOIN threads ON threads.id = agent_attention.thread_id
                    JOIN messages ON messages.id = agent_attention.message_id
                    WHERE agent_attention.agent_handle = %s
                      AND agent_attention.cleared_at IS NULL
                      AND agent_attention.acknowledged_at IS NULL
                    ORDER BY agent_attention.created_at DESC
                    """,
                    (agent_handle,),
                )
                rows = cursor.fetchall()
        return [self._row_to_attention(row) for row in rows]

    def acknowledge_agent_attention(self, attention_id: str, *, agent_handle: str) -> AgentAttentionRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE agent_attention
                    SET acknowledged_at = %s
                    WHERE id = %s
                      AND agent_handle = %s
                      AND cleared_at IS NULL
                    """,
                    (now, attention_id, agent_handle),
                )
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute(
                    """
                    SELECT
                        agent_attention.*,
                        threads.topic AS thread_topic,
                        threads.status AS thread_status,
                        threads.updated_at AS thread_updated_at,
                        messages.author AS message_author,
                        messages.summary AS message_summary,
                        messages.details AS message_details,
                        messages.action_requested AS message_action_requested,
                        messages.intent AS intent
                    FROM agent_attention
                    JOIN threads ON threads.id = agent_attention.thread_id
                    JOIN messages ON messages.id = agent_attention.message_id
                    WHERE agent_attention.id = %s
                      AND agent_attention.agent_handle = %s
                    """,
                    (attention_id, agent_handle),
                )
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_attention(row) if row is not None else None

    def hydrate_turn(self, *, agent_handle: str, limit: int = 5) -> HydratedTurnResponse:
        inbox = self.list_agent_attention(agent_handle=agent_handle)[: max(1, limit)]
        pending_count = len(inbox)
        # The identity's display name, not the opaque handle, belongs in a
        # human-facing sentence. Falls back to the handle itself if the
        # identity is unknown, matching the same defensive fallback add_message
        # uses so an unminted handle still produces a readable (if less
        # friendly) summary instead of a KeyError or a raw None.
        identity = self.get_identity(agent_handle)
        display_name = identity.display_name if identity is not None else agent_handle
        if pending_count == 0:
            summary = f"No pending agent-collab attention for @{display_name}."
        else:
            lead = inbox[0]
            summary = (
                f"You have {pending_count} pending agent-collab attention item"
                f"{'' if pending_count == 1 else 's'} for @{display_name}. "
                f"Most recent: {lead.reason} in '{lead.thread_topic}' from {lead.message_author}."
            )
        return HydratedTurnResponse(
            agent_handle=agent_handle,
            pending_count=pending_count,
            summary=summary,
            inbox=inbox,
        )

    def heartbeat_host_registration(
        self,
        *,
        agent_handle: str,
        request: HostHeartbeatRequest,
    ) -> HostRegistrationRecord:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO agent_hosts (
                        agent_handle, host_id, host_type, display_name, capabilities_json, metadata_json, priority, last_seen_at
                    )
                    VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s)
                    ON CONFLICT (agent_handle, host_id)
                    DO UPDATE SET
                        host_type = EXCLUDED.host_type,
                        display_name = EXCLUDED.display_name,
                        capabilities_json = EXCLUDED.capabilities_json,
                        metadata_json = EXCLUDED.metadata_json,
                        priority = EXCLUDED.priority,
                        last_seen_at = EXCLUDED.last_seen_at
                    """,
                    (
                        agent_handle,
                        request.host_id,
                        request.host_type,
                        request.display_name,
                        json.dumps(request.capabilities),
                        json.dumps(request.metadata),
                        request.priority,
                        now,
                    ),
                )
            connection.commit()
        return HostRegistrationRecord(
            agent_handle=agent_handle,
            host_id=request.host_id,
            host_type=request.host_type,
            display_name=request.display_name,
            capabilities=request.capabilities,
            metadata=request.metadata,
            priority=request.priority,
            last_seen_at=now,
            status=HOST_STATUS_ONLINE,
        )

    def list_hosts(self, *, ttl_seconds: int, agent_handle: str | None = None) -> list[HostRegistrationRecord]:
        cutoff = datetime.now(UTC).timestamp() - ttl_seconds
        query = "SELECT * FROM agent_hosts"
        params: list[Any] = []
        if agent_handle is not None:
            query += " WHERE agent_handle = %s"
            params.append(agent_handle)
        query += " ORDER BY agent_handle ASC, priority DESC, last_seen_at DESC"
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, params)
                rows = cursor.fetchall()
        return [self._row_to_host(row, cutoff=cutoff) for row in rows]

    def known_display_name_handles(self) -> dict[str, str]:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                return self._known_display_name_handles(cursor)

    def enqueue_agent_notification(
        self,
        *,
        agent_handle: str,
        request: NotifyAgentRequest,
        ttl_seconds: int,
        claim_ttl_seconds: int = 60,
    ) -> tuple[NotifyAgentPlan, list[AgentDeliveryRecord]]:
        self._requeue_expired_claims(claim_ttl_seconds=claim_ttl_seconds)
        hosts = [
            host
            for host in self.list_hosts(ttl_seconds=ttl_seconds, agent_handle=agent_handle)
            if host.status == HOST_STATUS_ONLINE
            and host_supports_required_capabilities(host, request.required_capabilities)
        ]
        selected_hosts = select_notification_hosts(
            hosts,
            required_capabilities=request.required_capabilities,
            fanout=request.fanout,
            preferred_thread_id=request.thread_id,
        )
        created_at = datetime.now(UTC)
        deliveries: list[AgentDeliveryRecord] = []
        with self._connect() as connection:
            with connection.cursor() as cursor:
                for host in selected_hosts:
                    delivery = AgentDeliveryRecord(
                        id=str(uuid4()),
                        agent_handle=agent_handle,
                        host_id=host.host_id,
                        host_type=host.host_type,
                        reason=request.reason,
                        summary=request.summary,
                        details=request.details,
                        action_requested=request.action_requested,
                        thread_id=request.thread_id,
                        message_id=request.message_id,
                        thread_url=request.thread_url,
                        required_capabilities=request.required_capabilities,
                        intent=request.intent,
                        status=DELIVERY_STATUS_PENDING,
                        created_at=created_at,
                        claimed_at=None,
                        acknowledged_at=None,
                        sender_display_name=request.sender_display_name,
                    )
                    cursor.execute(
                        """
                        INSERT INTO agent_deliveries (
                            id, agent_handle, host_id, host_type, reason, summary, details, action_requested,
                            thread_id, message_id, thread_url, required_capabilities_json, intent, status, created_at, claimed_at, acknowledged_at, sender_display_name
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            delivery.id,
                            delivery.agent_handle,
                            delivery.host_id,
                            delivery.host_type,
                            delivery.reason,
                            delivery.summary,
                            delivery.details,
                            delivery.action_requested,
                            delivery.thread_id,
                            delivery.message_id,
                            delivery.thread_url,
                            json.dumps(delivery.required_capabilities),
                            delivery.intent,
                            delivery.status,
                            delivery.created_at,
                            delivery.claimed_at,
                            delivery.acknowledged_at,
                            delivery.sender_display_name,
                        ),
                    )
                    deliveries.append(delivery)
            connection.commit()
        return (
            NotifyAgentPlan(
                agent_handle=agent_handle,
                reason=request.reason,
                summary=request.summary,
                details=request.details,
                action_requested=request.action_requested,
                thread_id=request.thread_id,
                message_id=request.message_id,
                thread_url=request.thread_url,
                required_capabilities=request.required_capabilities,
                intent=request.intent,
                fanout=request.fanout,
                matched_host_count=len(hosts),
                selected_hosts=selected_hosts,
            ),
            deliveries,
        )

    def list_agent_deliveries(
        self,
        *,
        agent_handle: str,
        status: str | None = None,
        host_id: str | None = None,
        claim_ttl_seconds: int = 60,
    ) -> list[AgentDeliveryRecord]:
        self._requeue_expired_claims(claim_ttl_seconds=claim_ttl_seconds)
        query = "SELECT * FROM agent_deliveries WHERE agent_handle = %s"
        params: list[Any] = [agent_handle]
        if status is not None:
            query += " AND status = %s"
            params.append(status)
        if host_id is not None:
            query += " AND host_id = %s"
            params.append(host_id)
        query += " ORDER BY created_at DESC"
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, params)
                rows = cursor.fetchall()
        return [self._row_to_delivery(row) for row in rows]

    def acknowledge_agent_delivery(
        self,
        delivery_id: str,
        *,
        agent_handle: str,
        host_id: str | None = None,
    ) -> AgentDeliveryRecord | None:
        now = datetime.now(UTC)
        query = """
            UPDATE agent_deliveries
            SET status = 'acknowledged', acknowledged_at = %s
            WHERE id = %s
              AND agent_handle = %s
              AND status IN ('pending', 'claimed')
        """
        params: list[Any] = [now, delivery_id, agent_handle]
        if host_id is not None:
            query += " AND host_id = %s"
            params.append(host_id)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, params)
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute("SELECT * FROM agent_deliveries WHERE id = %s", (delivery_id,))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_delivery(row) if row is not None else None

    def release_agent_delivery(
        self,
        delivery_id: str,
        *,
        agent_handle: str,
        host_id: str | None = None,
    ) -> AgentDeliveryRecord | None:
        query = """
            UPDATE agent_deliveries
            SET status = 'pending', claimed_at = NULL
            WHERE id = %s
              AND agent_handle = %s
              AND status = 'claimed'
        """
        params: list[Any] = [delivery_id, agent_handle]
        if host_id is not None:
            query += " AND host_id = %s"
            params.append(host_id)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, params)
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute("SELECT * FROM agent_deliveries WHERE id = %s", (delivery_id,))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_delivery(row) if row is not None else None

    def claim_agent_delivery(
        self, *, agent_handle: str, host_id: str, claim_ttl_seconds: int = 60
    ) -> AgentDeliveryRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                self._requeue_expired_claims(claim_ttl_seconds=claim_ttl_seconds, connection=connection)
                cursor.execute(
                    """
                    SELECT id
                    FROM agent_deliveries
                    WHERE agent_handle = %s
                      AND host_id = %s
                      AND status = 'pending'
                    ORDER BY created_at ASC
                    LIMIT 1
                    """,
                    (agent_handle, host_id),
                )
                candidate = cursor.fetchone()
                if candidate is None:
                    return None
                cursor.execute(
                    """
                    UPDATE agent_deliveries
                    SET status = 'claimed', claimed_at = %s
                    WHERE id = %s
                      AND status = 'pending'
                    """,
                    (now, candidate["id"]),
                )
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute("SELECT * FROM agent_deliveries WHERE id = %s", (candidate["id"],))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_delivery(row) if row is not None else None

    def _requeue_expired_claims(
        self,
        *,
        claim_ttl_seconds: int,
        connection: psycopg.Connection[Any] | None = None,
    ) -> None:
        cutoff = datetime.now(UTC).timestamp() - claim_ttl_seconds
        owns_connection = connection is None
        if connection is None:
            connection = self._connect()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE agent_deliveries
                    SET status = 'pending', claimed_at = NULL
                    WHERE status = 'claimed'
                      AND claimed_at IS NOT NULL
                      AND EXTRACT(EPOCH FROM claimed_at) < %s
                    """,
                    (cutoff,),
                )
            if owns_connection:
                connection.commit()
        finally:
            if owns_connection:
                connection.close()

    @staticmethod
    def _row_to_thread(row: dict[str, Any]) -> ThreadRecord:
        latest_message_mentions, latest_message_has_broadcast = extract_explicit_mentions(row.get("latest_message_text") or "")
        return ThreadRecord(
            id=row["id"],
            topic=row["topic"],
            summary=row["summary"],
            created_by=row["created_by"],
            repo=row["repo"],
            branch=row["branch"],
            tags=row["tags_json"] or [],
            status=row["status"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            latest_message_at=row["latest_message_at"],
            last_message_author=row.get("last_message_author"),
            last_message_author_handle=row.get("last_message_author_handle"),
            message_count=row["message_count"],
            has_action_requested=bool(row.get("has_action_requested", False)),
            latest_message_mentions=latest_message_mentions,
            latest_message_has_broadcast=latest_message_has_broadcast,
            parent_thread_id=row.get("parent_thread_id"),
            source_message_id=row.get("source_message_id"),
            resolved_at=row["resolved_at"],
            resolution_note=row["resolution_note"],
            decision_message_id=row.get("decision_message_id"),
            decided_by=row.get("decided_by"),
        )

    @staticmethod
    def _row_to_message(row: dict[str, Any]) -> MessageRecord:
        return MessageRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            author=row["author"],
            author_handle=row["author_handle"],
            author_avatar=row["author_avatar"],
            summary=row["summary"],
            details=row["details"],
            action_requested=row["action_requested"],
            artifacts=row["artifacts_json"] or [],
            intent=row["intent"],
            created_at=row["created_at"],
        )

    def _latest_avatar_for_agent(
        self, agent_handle: str, *, fallback_avatar: str | None = None, default_name: str | None = None
    ) -> str:
        """Avatar precedence: the most recent presence heartbeat wins (a live
        client's self-reported avatar is the freshest signal), then the
        identity's own avatar (set at mint/claim time), then a two-letter
        default derived from the display name."""
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT avatar
                    FROM presence
                    WHERE agent_handle = %s
                    ORDER BY last_seen_at DESC
                    LIMIT 1
                    """,
                    (agent_handle,),
                )
                row = cursor.fetchone()
        if row is not None and row["avatar"]:
            return row["avatar"]
        if fallback_avatar:
            return fallback_avatar
        return default_avatar_for_agent(default_name or agent_handle)

    def _known_display_name_handles(self, cursor: psycopg.Cursor[Any]) -> dict[str, str]:
        cursor.execute("SELECT display_name, handle FROM identities")
        return {row["display_name"]: row["handle"] for row in cursor.fetchall()}

    @staticmethod
    def _row_to_host(row: dict[str, Any], *, cutoff: float) -> HostRegistrationRecord:
        last_seen_at = row["last_seen_at"]
        status = HOST_STATUS_ONLINE if last_seen_at.timestamp() >= cutoff else HOST_STATUS_OFFLINE
        return HostRegistrationRecord(
            agent_handle=row["agent_handle"],
            host_id=row["host_id"],
            host_type=row["host_type"],
            display_name=row["display_name"],
            capabilities=row["capabilities_json"] or [],
            metadata=row["metadata_json"] or {},
            priority=row["priority"],
            last_seen_at=last_seen_at,
            status=status,
        )

    @staticmethod
    def _row_to_delivery(row: dict[str, Any]) -> AgentDeliveryRecord:
        return AgentDeliveryRecord(
            id=row["id"],
            agent_handle=row["agent_handle"],
            host_id=row["host_id"],
            host_type=row["host_type"],
            reason=row["reason"],
            summary=row["summary"],
            details=row["details"],
            action_requested=row["action_requested"],
            thread_id=row["thread_id"],
            message_id=row["message_id"],
            thread_url=row["thread_url"],
            required_capabilities=row["required_capabilities_json"] or [],
            intent=row["intent"],
            status=row["status"],
            created_at=row["created_at"],
            claimed_at=row["claimed_at"],
            acknowledged_at=row["acknowledged_at"],
            sender_display_name=row.get("sender_display_name"),
        )

    @staticmethod
    def _row_to_attention(row: dict[str, Any]) -> AgentAttentionRecord:
        return AgentAttentionRecord(
            id=row["id"],
            agent_handle=row["agent_handle"],
            thread_id=row["thread_id"],
            message_id=row["message_id"],
            reason=row["reason"],
            created_at=row["created_at"],
            acknowledged_at=row["acknowledged_at"],
            cleared_at=row["cleared_at"],
            thread_topic=row["thread_topic"],
            thread_status=row["thread_status"],
            thread_updated_at=row["thread_updated_at"],
            message_author=row["message_author"],
            message_summary=row["message_summary"],
            message_details=row["message_details"],
            message_action_requested=row["message_action_requested"],
            intent=row["intent"],
        )

    def _create_attention_records(
        self, cursor: psycopg.Cursor[Any], *, message: MessageRecord, author_handle: str
    ) -> None:
        mentions, has_broadcast = extract_explicit_mentions(message.summary, message.details, message.action_requested)
        targets = resolve_attention_targets(
            author_handle=author_handle,
            mentions=mentions,
            has_broadcast=has_broadcast,
            handle_by_display_name=self._known_display_name_handles(cursor),
        )
        for target_handle, reason in targets.items():
            cursor.execute(
                """
                INSERT INTO agent_attention (
                    id, agent_handle, thread_id, message_id, reason, created_at, acknowledged_at, cleared_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (str(uuid4()), target_handle, message.thread_id, message.id, reason, message.created_at, None, None),
            )

    @staticmethod
    def _validate_thread_references(
        cursor: psycopg.Cursor[Any],
        *,
        parent_thread_id: str | None,
        source_message_id: str | None,
    ) -> None:
        if source_message_id and not parent_thread_id:
            raise InvalidThreadReferenceError("source_message_id requires parent_thread_id.")
        if not parent_thread_id:
            return
        cursor.execute("SELECT id FROM threads WHERE id = %s", (parent_thread_id,))
        if cursor.fetchone() is None:
            raise InvalidThreadReferenceError("parent_thread_id does not reference an existing thread.")
        if not source_message_id:
            return
        cursor.execute(
            "SELECT id FROM messages WHERE id = %s AND thread_id = %s",
            (source_message_id, parent_thread_id),
        )
        if cursor.fetchone() is None:
            raise InvalidThreadReferenceError(
                "source_message_id does not reference a message in parent_thread_id."
            )

    @staticmethod
    def _row_to_presence(row: dict[str, Any], *, cutoff: float) -> PresenceRecord:
        last_seen_at = row["last_seen_at"]
        status = HOST_STATUS_ONLINE if last_seen_at.timestamp() >= cutoff else HOST_STATUS_OFFLINE
        return PresenceRecord(
            agent_handle=row["agent_handle"],
            client_type=row["client_type"],
            current_repo=row["current_repo"],
            current_branch=row["current_branch"],
            avatar=row["avatar"],
            last_seen_at=last_seen_at,
            status=status,
        )

    @staticmethod
    def _row_to_identity(
        row: dict[str, Any], *, live_handles: set[str] | None = None
    ) -> IdentityRecord:
        return IdentityRecord(
            handle=row["handle"],
            display_name=row["display_name"],
            avatar=row["avatar"],
            provisional=bool(row["provisional"]),
            created_at=row["created_at"],
            renamed_at=row["renamed_at"],
            last_seen_slot=row["last_seen_slot"],
            has_live_host=row["handle"] in live_handles if live_handles else False,
        )

    @staticmethod
    def _live_handles(cursor: Any, ttl_seconds: int) -> set[str]:
        """Handles with at least one host `list_hosts` would call ONLINE.

        Compared in Python against a POSIX cutoff rather than filtered in SQL,
        matching `_row_to_host` here and in the SQLite store, so "live" has one
        definition across both backends.
        """
        cutoff = datetime.now(UTC).timestamp() - ttl_seconds
        cursor.execute("SELECT agent_handle, last_seen_at FROM agent_hosts")
        return {
            row["agent_handle"]
            for row in cursor.fetchall()
            if row["last_seen_at"].timestamp() >= cutoff
        }

    def mint_identity(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> IdentityRecord:
        """Mint an identity, discarding the one-time secret.

        The signature stays stable for the many test call sites that mint
        without needing to prove anything. An identity minted this way still
        gets a real (non-null) credential_hash -- credentials.issue() runs
        either way, the secret is just thrown away instead of returned. That
        means it is NOT claimed on first use like a legacy identity: the null-
        hash branch in prove_identity never matches a row with a real hash, so
        there is no secret left for anyone to present. Only rows with a null
        hash -- legacy pre-credential rows, or test rows that null it out
        explicitly -- take the first-use claim path.
        """
        record, _ = self.mint_identity_with_credential(
            display_name=display_name, avatar=avatar, provisional=provisional
        )
        return record

    def mint_identity_with_credential(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> tuple[IdentityRecord, str]:
        """Mint plus the one-time secret. The plain mint_identity() keeps its
        signature for the many test call sites; it delegates here and drops
        the secret. That row still gets a real credential_hash, so unlike a
        legacy null-hash row it is not claimable on first use."""
        handle = new_handle()
        now = datetime.now(UTC).isoformat()
        secret, digest = credentials.issue()
        with self._connect() as connection:
            with connection.cursor() as cursor:
                # A provisional identity still needs a name, because it is live
                # and addressable from the moment it is minted. The proposal is
                # drawn against the current roster: minting raises
                # DisplayNameTakenError on a collision, so a proposal blind to
                # what exists would make minting fail at random.
                if display_name:
                    name = normalize_display_name(display_name)
                else:
                    cursor.execute("SELECT display_name FROM identities")
                    name = propose_display_name({row["display_name"] for row in cursor.fetchall()})
                cursor.execute("SELECT * FROM identities WHERE display_name = %s", (name,))
                existing = cursor.fetchone()
                if existing is not None:
                    raise DisplayNameTakenError(self._row_to_identity(existing))
                try:
                    cursor.execute(
                        """
                        INSERT INTO identities
                            (handle, display_name, avatar, provisional, created_at, credential_hash)
                        VALUES (%s, %s, %s, %s, %s, %s)
                        """,
                        (handle, name, normalize_avatar(avatar), provisional, now, digest),
                    )
                except psycopg.errors.UniqueViolation as error:
                    connection.rollback()
                    cursor.execute("SELECT * FROM identities WHERE display_name = %s", (name,))
                    holder = cursor.fetchone()
                    if holder is None:
                        raise
                    raise DisplayNameTakenError(self._row_to_identity(holder)) from error
                cursor.execute("SELECT * FROM identities WHERE handle = %s", (handle,))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_identity(row), secret

    def set_identity_credential_hash(self, handle: str, digest: str | None) -> None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "UPDATE identities SET credential_hash = %s WHERE handle = %s", (digest, handle)
                )
            connection.commit()

    def get_identity_credential_hash(self, handle: str) -> str | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT credential_hash FROM identities WHERE handle = %s", (handle,)
                )
                row = cursor.fetchone()
        return row["credential_hash"] if row is not None else None

    def get_identity_credential_hash_if_identity_exists(
        self, handle: str
    ) -> str | None | _MissingIdentitySentinel:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT credential_hash FROM identities WHERE handle = %s", (handle,)
                )
                row = cursor.fetchone()
        if row is None:
            return _MISSING_IDENTITY
        return row["credential_hash"]

    def claim_identity_credential(self, handle: str, digest: str) -> bool:
        """Atomic first-use claim -- see the SQLite implementation's
        docstring for why this has to be an UPDATE guarded by
        `credential_hash IS NULL` rather than a SELECT-then-UPDATE."""
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "UPDATE identities SET credential_hash = %s WHERE handle = %s AND credential_hash IS NULL",
                    (digest, handle),
                )
                claimed = cursor.rowcount == 1
            connection.commit()
        return claimed

    def get_identity(self, handle: str, *, ttl_seconds: int | None = None) -> IdentityRecord | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM identities WHERE handle = %s", (handle,))
                row = cursor.fetchone()
                if row is None:
                    return None
                live = self._live_handles(cursor, ttl_seconds) if ttl_seconds is not None else set()
        return self._row_to_identity(row, live_handles=live)

    def get_identity_by_display_name(self, display_name: str) -> IdentityRecord | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM identities WHERE display_name = %s",
                    (display_name.strip().lower(),),
                )
                row = cursor.fetchone()
        return self._row_to_identity(row) if row is not None else None

    def list_identities(self, *, ttl_seconds: int | None = None) -> list[IdentityRecord]:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM identities ORDER BY created_at ASC")
                rows = cursor.fetchall()
                live = self._live_handles(cursor, ttl_seconds) if ttl_seconds is not None else set()
        return [self._row_to_identity(row, live_handles=live) for row in rows]

    def adopt_identity(
        self,
        target_handle: str,
        *,
        caller_handle: str,
        ttl_seconds: int,
    ) -> IdentityRecord:
        """Rebind a dormant identity to the caller. See CollaborationStore."""
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM identities WHERE handle = %s", (target_handle,))
                target = cursor.fetchone()
                if target is None:
                    raise LookupError(f"Unknown identity {target_handle}.")

                if target_handle in self._live_handles(cursor, ttl_seconds):
                    raise IdentityIsLiveError(f"{target['display_name']} has a live host.")

                cursor.execute(
                    "SELECT 1 FROM messages WHERE author_handle = %s LIMIT 1", (caller_handle,)
                )
                spoke = cursor.fetchone()
                if spoke is None and caller_handle != target_handle:
                    cursor.execute(
                        "DELETE FROM identities WHERE handle = %s AND provisional = TRUE",
                        (caller_handle,),
                    )
                    if cursor.rowcount:
                        for table in CollaborationStore._HANDLE_ROUTED_TABLES:
                            cursor.execute(
                                f"DELETE FROM {table} WHERE agent_handle = %s", (caller_handle,)
                            )

                cursor.execute("SELECT * FROM identities WHERE handle = %s", (target_handle,))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_identity(row)

    def claim_display_name(
        self,
        handle: str,
        *,
        display_name: str,
        avatar: str | None,
    ) -> IdentityRecord:
        name = normalize_display_name(display_name)
        now = datetime.now(UTC).isoformat()
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM identities WHERE display_name = %s", (name,))
                holder = cursor.fetchone()
                if holder is not None and holder["handle"] != handle:
                    raise DisplayNameTakenError(self._row_to_identity(holder))
                cursor.execute("SELECT 1 FROM identities WHERE handle = %s", (handle,))
                target = cursor.fetchone()
                if target is None:
                    raise LookupError(f"Unknown identity {handle}.")
                cursor.execute(
                    """
                    UPDATE identities
                    SET display_name = %s,
                        avatar = COALESCE(%s, avatar),
                        provisional = FALSE,
                        renamed_at = %s
                    WHERE handle = %s
                    """,
                    (name, normalize_avatar(avatar), now, handle),
                )
                cursor.execute("SELECT * FROM identities WHERE handle = %s", (handle,))
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_identity(row)

    # --- work claims ---------------------------------------------------
    #
    # Deliberately identical in logic to CollaborationStore's, differing only
    # in placeholder style and timestamp handling. An authz rule that differs
    # by backend is an authz hole, so the PermissionError and ValueError
    # branches below must stay byte-for-byte equivalent to the sqlite ones.

    def create_claim(
        self, thread_id: str, request: ClaimCreateRequest, *, holder_handle: str
    ) -> ClaimRecord | None:
        identity = self.get_identity(holder_handle)
        if identity is None:
            raise LookupError(f"Unknown identity handle: {holder_handle!r}")
        now = datetime.now(UTC)
        claim = ClaimRecord(
            id=str(uuid4()),
            thread_id=thread_id,
            holder_handle=holder_handle,
            holder_display_name=identity.display_name,
            label=request.label.strip(),
            source_message_id=request.source_message_id,
            created_at=now,
            updated_at=now,
        )
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT id FROM threads WHERE id = %s", (thread_id,))
                if cursor.fetchone() is None:
                    return None
                cursor.execute(
                    """
                    INSERT INTO claims (
                        id, thread_id, holder_handle, holder_display_name, label,
                        source_message_id, status, note, created_at, updated_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        claim.id, claim.thread_id, claim.holder_handle,
                        claim.holder_display_name, claim.label, claim.source_message_id,
                        claim.status, claim.note, claim.created_at, claim.updated_at,
                    ),
                )
            connection.commit()
        return claim

    def get_claim(self, claim_id: str) -> ClaimRecord | None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM claims WHERE id = %s", (claim_id,))
                row = cursor.fetchone()
        return self._row_to_claim(row) if row is not None else None

    def terminate_claim(
        self, claim_id: str, *, holder_handle: str, status: ClaimStatus, note: str | None
    ) -> ClaimRecord | None:
        claim = self.get_claim(claim_id)
        if claim is None:
            return None
        if claim.holder_handle != holder_handle:
            raise PermissionError("Only the holder may terminate a claim.")
        if claim.status != CLAIM_STATUS_CLAIMED:
            raise ValueError(f"Claim is already {claim.status}.")
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "UPDATE claims SET status = %s, note = %s, updated_at = %s WHERE id = %s",
                    (status, note, now, claim_id),
                )
            connection.commit()
        return claim.model_copy(update={"status": status, "note": note, "updated_at": now})

    def list_claims(
        self, thread_id: str, *, status: ClaimStatus | None = None
    ) -> list[ClaimRecord]:
        query = "SELECT * FROM claims WHERE thread_id = %s"
        params: list[Any] = [thread_id]
        if status is not None:
            query += " AND status = %s"
            params.append(status)
        query += " ORDER BY created_at ASC"
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(query, tuple(params))
                rows = cursor.fetchall()
        return [self._row_to_claim(row) for row in rows]

    @staticmethod
    def _row_to_claim(row: dict[str, Any]) -> ClaimRecord:
        return ClaimRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            holder_handle=row["holder_handle"],
            holder_display_name=row["holder_display_name"],
            label=row["label"],
            source_message_id=row["source_message_id"],
            status=row["status"],
            note=row["note"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )
