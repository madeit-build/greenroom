import json
import sqlite3
import sys
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Iterator, Protocol
from uuid import uuid4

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
    PresenceClientType,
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


class InvalidThreadReferenceError(ValueError):
    pass


class ThreadAlreadyDecidedError(Exception):
    """A decided thread cannot be decided again; supersede it instead."""


class DisplayNameTakenError(Exception):
    """A display name is held by another identity."""

    def __init__(self, holder: "IdentityRecord") -> None:
        # The message is surfaced verbatim as a 409 detail, so it must not print
        # the holder's handle: a handle is a routing key, meaningless to whoever
        # asked for the name and not theirs to be told. The holder stays on the
        # exception for callers that genuinely need it.
        super().__init__(
            f"{holder.display_name!r} is already held by another identity. Pick another name."
        )
        self.holder = holder


class IdentityIsLiveError(Exception):
    """An identity with a live host cannot be adopted."""


class _MissingIdentitySentinel:
    """Distinguishes 'no such identity' from 'identity exists, unclaimed'.

    `get_identity_credential_hash_if_identity_exists` returns this sentinel,
    `None`, or a digest -- three states, not two. Collapsing "no such
    identity" into "unclaimed" would let a caller assert a handle that was
    never minted and have first-use claim bind it into existence, which is
    exactly the enumeration/forgery hole proof-of-identity exists to close.
    """

    def __repr__(self) -> str:  # pragma: no cover - debug aid only
        return "MISSING_IDENTITY"


_MISSING_IDENTITY = _MissingIdentitySentinel()


class MigrationReport:
    """What the one-way `agent_name` -> `agent_handle` migration did, summarised
    to stderr once it has run.

    A migration that cannot be undone must not be silent: it mints identities,
    rewrites routing rows, merges rows that collide under normalization, and
    substitutes names the mention grammar refuses. Every one of those is a
    decision the operator would otherwise have no record of. Shared by both
    stores deliberately -- the two run the same migration and should report it
    in the same words -- but it holds no SQL and no store state.
    """

    def __init__(self, store_label: str) -> None:
        self.store_label = store_label
        self.minted: list[str] = []
        self.substituted: list[tuple[str, str]] = []
        self.rewritten: dict[str, int] = {}
        self.unmapped: dict[str, list[str]] = {}
        self.merged: list[tuple[str, str, str]] = []

    def rewrote(self, table: str, rows: int) -> None:
        self.rewritten[table] = self.rewritten.get(table, 0) + rows

    def could_not_map(self, table: str, raw_name: str) -> None:
        self.unmapped.setdefault(table, []).append(raw_name)

    def merged_row(self, table: str, dropped: str, kept: str) -> None:
        self.merged.append((table, dropped, kept))

    def emit(self) -> None:
        lines = [f"[agent-collab] identity-handle migration ({self.store_label}):"]
        lines.append(f"  identities minted: {len(self.minted)}")
        for display_name in sorted(self.minted):
            lines.append(f"    minted {display_name!r}")
        for original, substitute in self.substituted:
            lines.append(
                f"    substituted {original!r} -> {substitute!r} "
                "(reserved or unmentionable under the naming grammar)"
            )
        for table in sorted(self.rewritten):
            lines.append(f"  rows rewritten in {table}: {self.rewritten[table]}")
        for table, dropped, kept in self.merged:
            lines.append(
                f"  merged in {table}: dropped the row for {dropped!r}, "
                f"kept the more recent row for {kept!r}"
            )
        for table in sorted(self.unmapped):
            for raw_name in self.unmapped[table]:
                lines.append(
                    f"  LEFT UNMAPPED in {table}: {raw_name!r} did not normalize to a name; "
                    "its rows still carry the raw value"
                )
        print("\n".join(lines), file=sys.stderr)


class CollaborationStoreProtocol(Protocol):
    def create_thread(self, request: ThreadCreateRequest, *, created_by: MessageAuthor) -> ThreadRecord: ...
    def list_threads(
        self,
        *,
        status: str | None = None,
        repo: str | None = None,
        branch: str | None = None,
        topic: str | None = None,
        limit: int = 100,
    ) -> list[ThreadRecord]: ...
    def get_thread(self, thread_id: str) -> ThreadRecord | None: ...
    def get_thread_detail(self, thread_id: str) -> ThreadDetail | None: ...
    def thread_lineage(self, thread_id: str) -> ThreadLineage | None: ...
    def add_message(
        self,
        thread_id: str,
        request: MessageCreateRequest,
        *,
        author_handle: str,
    ) -> MessageRecord | None: ...
    def resolve_thread(self, thread_id: str, request: ResolveThreadRequest) -> ThreadRecord | None: ...
    def create_claim(
        self, thread_id: str, request: ClaimCreateRequest, *, holder_handle: str
    ) -> ClaimRecord | None: ...
    def get_claim(self, claim_id: str) -> ClaimRecord | None: ...
    def terminate_claim(
        self, claim_id: str, *, holder_handle: str, status: ClaimStatus, note: str | None
    ) -> ClaimRecord | None: ...
    def list_claims(
        self, thread_id: str, *, status: ClaimStatus | None = None
    ) -> list[ClaimRecord]: ...
    def decide_thread(
        self,
        thread_id: str,
        *,
        message_id: str,
        decided_by: MessageAuthor,
    ) -> ThreadRecord | None: ...
    def list_messages_after(
        self,
        thread_id: str,
        *,
        after: str | None = None,
        limit: int = 200,
    ) -> ThreadMessagesAfterResponse | None: ...
    def mark_thread_read(
        self,
        thread_id: str,
        *,
        agent_handle: str,
        last_read_message_id: str | None = None,
    ) -> ThreadReadCursorRecord | None: ...
    def heartbeat_presence(
        self,
        *,
        agent_handle: str,
        request: PresenceHeartbeatRequest,
    ) -> PresenceRecord: ...
    def list_presence(self, *, ttl_seconds: int) -> list[PresenceRecord]: ...
    def list_agent_attention(self, *, agent_handle: str) -> list[AgentAttentionRecord]: ...
    def acknowledge_agent_attention(self, attention_id: str, *, agent_handle: str) -> AgentAttentionRecord | None: ...
    def hydrate_turn(self, *, agent_handle: str, limit: int = 5) -> HydratedTurnResponse: ...
    def heartbeat_host_registration(
        self,
        *,
        agent_handle: str,
        request: HostHeartbeatRequest,
    ) -> HostRegistrationRecord: ...
    def list_hosts(self, *, ttl_seconds: int, agent_handle: str | None = None) -> list[HostRegistrationRecord]: ...
    def known_display_name_handles(self) -> dict[str, str]: ...
    def mint_identity(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> IdentityRecord: ...
    def mint_identity_with_credential(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> tuple[IdentityRecord, str]: ...
    def set_identity_credential_hash(self, handle: str, digest: str | None) -> None: ...
    def get_identity_credential_hash(self, handle: str) -> str | None: ...
    def get_identity_credential_hash_if_identity_exists(
        self, handle: str
    ) -> str | None | _MissingIdentitySentinel: ...
    def claim_identity_credential(self, handle: str, digest: str) -> bool: ...
    def get_identity(
        self, handle: str, *, ttl_seconds: int | None = None
    ) -> IdentityRecord | None: ...
    def get_identity_by_display_name(self, display_name: str) -> IdentityRecord | None: ...
    def list_identities(self, *, ttl_seconds: int | None = None) -> list[IdentityRecord]: ...
    def adopt_identity(
        self, target_handle: str, *, caller_handle: str, ttl_seconds: int
    ) -> IdentityRecord: ...
    def claim_display_name(
        self,
        handle: str,
        *,
        display_name: str,
        avatar: str | None,
    ) -> IdentityRecord: ...
    def enqueue_agent_notification(
        self,
        *,
        agent_handle: str,
        request: NotifyAgentRequest,
        ttl_seconds: int,
        claim_ttl_seconds: int = 60,
    ) -> tuple[NotifyAgentPlan, list[AgentDeliveryRecord]]: ...
    def list_agent_deliveries(
        self,
        *,
        agent_handle: str,
        status: str | None = None,
        host_id: str | None = None,
        claim_ttl_seconds: int = 60,
    ) -> list[AgentDeliveryRecord]: ...
    def claim_agent_delivery(
        self, *, agent_handle: str, host_id: str, claim_ttl_seconds: int = 60
    ) -> AgentDeliveryRecord | None: ...
    def acknowledge_agent_delivery(
        self,
        delivery_id: str,
        *,
        agent_handle: str,
        host_id: str | None = None,
    ) -> AgentDeliveryRecord | None: ...
    def release_agent_delivery(
        self,
        delivery_id: str,
        *,
        agent_handle: str,
        host_id: str | None = None,
    ) -> AgentDeliveryRecord | None: ...


class CollaborationStore:
    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self._db_path)
        connection.row_factory = sqlite3.Row
        try:
            yield connection
            connection.commit()
        finally:
            connection.close()

    def _initialize(self) -> None:
        with self._connect() as connection:
            # Tables are created first, using the final (post-migration)
            # column names throughout. `_ensure_columns` then runs before any
            # index is created: on a fresh database every routing table
            # already has `agent_handle` and the migration is a no-op; on a
            # database carrying the old `agent_name` shape, this is the step
            # that renames the column before an index tries to reference it.
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS threads (
                    id TEXT PRIMARY KEY,
                    topic TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    created_by TEXT NOT NULL,
                    repo TEXT,
                    branch TEXT,
                    tags_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    latest_message_at TEXT,
                    last_message_author TEXT,
                    last_message_author_handle TEXT,
                    message_count INTEGER NOT NULL DEFAULT 0,
                    parent_thread_id TEXT,
                    source_message_id TEXT,
                    resolved_at TEXT,
                    resolution_note TEXT,
                    FOREIGN KEY(parent_thread_id) REFERENCES threads(id)
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    author TEXT NOT NULL,
                    author_avatar TEXT,
                    author_handle TEXT,
                    summary TEXT,
                    details TEXT NOT NULL,
                    action_requested TEXT,
                    artifacts_json TEXT NOT NULL,
                    intent TEXT NOT NULL DEFAULT 'fyi',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                );

                CREATE TABLE IF NOT EXISTS claims (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    holder_handle TEXT NOT NULL,
                    holder_display_name TEXT NOT NULL,
                    label TEXT NOT NULL,
                    source_message_id TEXT,
                    status TEXT NOT NULL DEFAULT 'claimed',
                    note TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                );

                CREATE INDEX IF NOT EXISTS claims_thread_idx ON claims(thread_id, status);

                CREATE TABLE IF NOT EXISTS thread_read_cursors (
                    thread_id TEXT NOT NULL,
                    agent_handle TEXT NOT NULL,
                    last_read_message_id TEXT,
                    last_read_at TEXT NOT NULL,
                    PRIMARY KEY(thread_id, agent_handle),
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                );

                CREATE TABLE IF NOT EXISTS presence (
                    agent_handle TEXT NOT NULL,
                    client_type TEXT NOT NULL,
                    current_repo TEXT,
                    current_branch TEXT,
                    avatar TEXT,
                    last_seen_at TEXT NOT NULL,
                    PRIMARY KEY(agent_handle, client_type)
                );

                CREATE TABLE IF NOT EXISTS agent_hosts (
                    agent_handle TEXT NOT NULL,
                    host_id TEXT NOT NULL,
                    host_type TEXT NOT NULL,
                    display_name TEXT,
                    capabilities_json TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    priority INTEGER NOT NULL DEFAULT 100,
                    last_seen_at TEXT NOT NULL,
                    PRIMARY KEY(agent_handle, host_id)
                );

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
                    required_capabilities_json TEXT NOT NULL,
                    intent TEXT NOT NULL DEFAULT 'fyi',
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    claimed_at TEXT,
                    acknowledged_at TEXT,
                    sender_display_name TEXT
                );

                CREATE TABLE IF NOT EXISTS agent_attention (
                    id TEXT PRIMARY KEY,
                    agent_handle TEXT NOT NULL,
                    thread_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    acknowledged_at TEXT,
                    cleared_at TEXT,
                    FOREIGN KEY(thread_id) REFERENCES threads(id),
                    FOREIGN KEY(message_id) REFERENCES messages(id)
                );

                CREATE TABLE IF NOT EXISTS identities (
                    handle TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    avatar TEXT,
                    provisional INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    renamed_at TEXT,
                    last_seen_slot TEXT,
                    credential_hash TEXT
                );

                -- This depends on nothing the migration does (only the table
                -- above), and it must exist before `_ensure_columns` runs:
                -- without it, two processes racing to migrate the same
                -- legacy database could both insert the same display_name,
                -- leaving duplicate rows that permanently break every
                -- future INSERT INTO identities with an unrecoverable
                -- IntegrityError.
                CREATE UNIQUE INDEX IF NOT EXISTS identities_display_name
                ON identities(display_name);
                """
            )

            self._ensure_columns(connection)
            # Repairs any messages.author_handle / threads.last_message_author_handle
            # left NULL by an add_message call made after Task 4 added these
            # columns but before Task 6 taught add_message to populate them.
            # Called once here, at construction, rather than from
            # _ensure_columns on every store call (its original placement):
            # add_message now always writes author_handle, so no new NULLs
            # can appear after construction, which makes a single repair at
            # startup sufficient. _ensure_columns runs from dozens of store
            # methods, so calling this unconditionally from there charged
            # every single operation the cost of a SELECT over identities
            # plus two full-table DISTINCT scans, forever, even on a database
            # with nothing left to repair. Matches the Postgres store, which
            # has no per-call re-entry point and therefore only ever ran this
            # once already.
            self._backfill_author_handles(connection)

            connection.executescript(
                """
                CREATE INDEX IF NOT EXISTS messages_thread_created_idx
                ON messages(thread_id, created_at);

                CREATE INDEX IF NOT EXISTS threads_status_updated_idx
                ON threads(status, updated_at DESC);

                CREATE INDEX IF NOT EXISTS threads_repo_branch_updated_idx
                ON threads(repo, branch, updated_at DESC);

                CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                ON thread_read_cursors(agent_handle, last_read_at DESC);

                CREATE INDEX IF NOT EXISTS presence_last_seen_idx
                ON presence(last_seen_at DESC);

                CREATE INDEX IF NOT EXISTS agent_hosts_last_seen_idx
                ON agent_hosts(agent_handle, last_seen_at DESC);

                CREATE INDEX IF NOT EXISTS agent_deliveries_agent_status_idx
                ON agent_deliveries(agent_handle, status, created_at DESC);

                CREATE INDEX IF NOT EXISTS agent_attention_agent_pending_idx
                ON agent_attention(agent_handle, created_at DESC);
                """
            )

    def _ensure_columns(self, connection: sqlite3.Connection) -> None:
        columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(threads)").fetchall()
        }
        if "created_by" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN created_by TEXT")
            connection.execute("UPDATE threads SET created_by = 'system' WHERE created_by IS NULL")
        if "tags_json" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'")
        if "latest_message_at" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN latest_message_at TEXT")
        if "last_message_author" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN last_message_author TEXT")
        if "message_count" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0")
        if "parent_thread_id" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN parent_thread_id TEXT")
        if "source_message_id" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN source_message_id TEXT")
        if "decision_message_id" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN decision_message_id TEXT")
        if "decided_by" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN decided_by TEXT")
        message_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(messages)").fetchall()
        }
        if "author_avatar" not in message_columns:
            connection.execute("ALTER TABLE messages ADD COLUMN author_avatar TEXT")
        if "intent" not in message_columns:
            connection.execute("ALTER TABLE messages ADD COLUMN intent TEXT NOT NULL DEFAULT 'fyi'")
        cursor_tables = {
            row["name"]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "thread_read_cursors" not in cursor_tables:
            connection.execute(
                """
                CREATE TABLE thread_read_cursors (
                    thread_id TEXT NOT NULL,
                    agent_handle TEXT NOT NULL,
                    last_read_message_id TEXT,
                    last_read_at TEXT NOT NULL,
                    PRIMARY KEY(thread_id, agent_handle),
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                ON thread_read_cursors(agent_handle, last_read_at DESC)
                """
            )
        presence_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(presence)").fetchall()
        }
        if "avatar" not in presence_columns:
            connection.execute("ALTER TABLE presence ADD COLUMN avatar TEXT")
        host_tables = {
            row["name"]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "agent_hosts" not in host_tables:
            connection.execute(
                """
                CREATE TABLE agent_hosts (
                    agent_handle TEXT NOT NULL,
                    host_id TEXT NOT NULL,
                    host_type TEXT NOT NULL,
                    display_name TEXT,
                    capabilities_json TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    priority INTEGER NOT NULL DEFAULT 100,
                    last_seen_at TEXT NOT NULL,
                    PRIMARY KEY(agent_handle, host_id)
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS agent_hosts_last_seen_idx
                ON agent_hosts(agent_handle, last_seen_at DESC)
                """
            )
        if "agent_deliveries" not in host_tables:
            connection.execute(
                """
                CREATE TABLE agent_deliveries (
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
                    required_capabilities_json TEXT NOT NULL,
                    intent TEXT NOT NULL DEFAULT 'fyi',
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    claimed_at TEXT,
                    acknowledged_at TEXT,
                    sender_display_name TEXT
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS agent_deliveries_agent_status_idx
                ON agent_deliveries(agent_handle, status, created_at DESC)
                """
            )
        if "agent_attention" not in host_tables:
            connection.execute(
                """
                CREATE TABLE agent_attention (
                    id TEXT PRIMARY KEY,
                    agent_handle TEXT NOT NULL,
                    thread_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    acknowledged_at TEXT,
                    cleared_at TEXT,
                    FOREIGN KEY(thread_id) REFERENCES threads(id),
                    FOREIGN KEY(message_id) REFERENCES messages(id)
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS agent_attention_agent_pending_idx
                ON agent_attention(agent_handle, created_at DESC)
                """
            )
        delivery_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(agent_deliveries)").fetchall()
        }
        if "claimed_at" not in delivery_columns:
            connection.execute("ALTER TABLE agent_deliveries ADD COLUMN claimed_at TEXT")
        if "intent" not in delivery_columns:
            connection.execute("ALTER TABLE agent_deliveries ADD COLUMN intent TEXT NOT NULL DEFAULT 'fyi'")
        if "sender_display_name" not in delivery_columns:
            connection.execute("ALTER TABLE agent_deliveries ADD COLUMN sender_display_name TEXT")
        identity_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(identities)").fetchall()
        }
        if "credential_hash" not in identity_columns:
            connection.execute("ALTER TABLE identities ADD COLUMN credential_hash TEXT")
        self._relax_message_summary_not_null(connection)
        self._migrate_to_identity_handles(connection)

    def _relax_message_summary_not_null(self, connection: sqlite3.Connection) -> None:
        """Drop the NOT NULL on messages.summary.

        A message without an authored summary stores NULL. The short form
        shown in a notification is derived at the delivery boundary instead
        (see summaries.derive_delivery_summary), so nothing derived is ever
        written back here. SQLite cannot drop a constraint in place, so this
        is the standard rebuild: new table, copy, swap.

        This runs before `_migrate_to_identity_handles` (which is what adds
        `author_handle` to a pre-identity-handle database) and there has
        never been a migration that adds `action_requested` to a database
        old enough to predate it, so the source table here can legitimately
        be missing either column -- the copy tolerates both rather than
        assuming the final shape. `details` mirrors the source column's own
        NOT NULL-ness rather than hardcoding one: on every already-shipped
        (modern) database `details` is already `NOT NULL`, so the rebuilt
        table keeps that guarantee -- no row could violate it. On the
        pre-identity-handle fixtures, `details` was declared plain `TEXT`
        (nullable) from the start and may already hold a NULL row, so
        forcing `NOT NULL` there would make the copy itself fail; the
        rebuilt table stays nullable to match.

        `executescript` does not open a transaction and the caller's
        `connection.commit()` (in `_connect`) does not cover DDL that already
        completed piecemeal, so the whole script is wrapped in its own
        `BEGIN IMMEDIATE ... COMMIT` here: a failure partway through (a
        constraint violation, disk-full, SIGKILL, or two processes racing
        this migration on first boot -- `main.py` builds the store at
        import, so a multi-worker launch means concurrent `_initialize`
        calls on one file) must not leave `messages` dropped with the data
        stranded in `messages_rebuilt`, nor leave a leftover
        `messages_rebuilt` from a previous partial run permanently blocking
        every future startup with `CREATE TABLE messages_rebuilt` raising
        "table already exists". The leading `DROP TABLE IF EXISTS` clears
        that leftover before the transaction proper begins.
        """
        columns = connection.execute("PRAGMA table_info(messages)").fetchall()
        if not columns:
            return
        existing = {c["name"]: c for c in columns}
        summary_column = existing.get("summary")
        if summary_column is None or not summary_column["notnull"]:
            return
        author_handle_select = "author_handle" if "author_handle" in existing else "NULL"
        action_requested_select = "action_requested" if "action_requested" in existing else "NULL"
        intent_select = "intent" if "intent" in existing else "'fyi'"
        details_decl = "details TEXT NOT NULL" if existing["details"]["notnull"] else "details TEXT"
        # author_handle_select / action_requested_select / intent_select / details_decl
        # are f-string-interpolated directly into the SQL below, but they are never
        # anything other than literal branches on this connection's own
        # PRAGMA table_info(messages) output (a column name, "NULL", or a fixed
        # default) -- there is no external or user-controlled input here, so this
        # is not a SQL-injection site despite the interpolation.
        connection.executescript(
            f"""
            DROP TABLE IF EXISTS messages_rebuilt;
            BEGIN IMMEDIATE;
            CREATE TABLE messages_rebuilt (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                author TEXT NOT NULL,
                author_avatar TEXT,
                author_handle TEXT,
                summary TEXT,
                {details_decl},
                action_requested TEXT,
                artifacts_json TEXT NOT NULL,
                intent TEXT NOT NULL DEFAULT 'fyi',
                created_at TEXT NOT NULL,
                FOREIGN KEY(thread_id) REFERENCES threads(id)
            );
            INSERT INTO messages_rebuilt
                SELECT id, thread_id, author, author_avatar, {author_handle_select},
                       summary, details, {action_requested_select}, artifacts_json,
                       {intent_select}, created_at
                FROM messages;
            -- This DROP is only safe because PRAGMA foreign_keys is never
            -- enabled anywhere in this codebase. agent_attention has
            -- FOREIGN KEY(message_id) REFERENCES messages(id); with FK
            -- enforcement on, SQLite would either refuse this DROP outright
            -- or (depending on mode) let it through and leave
            -- agent_attention rows pointing at a message that no longer
            -- exists, losing data. If FK enforcement is ever turned on,
            -- this rebuild needs to migrate/clear agent_attention first.
            DROP TABLE messages;
            ALTER TABLE messages_rebuilt RENAME TO messages;
            COMMIT;
            """
        )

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

    # The subset of `_ROUTING_TABLES` whose PRIMARY KEY contains the agent name.
    # Normalization is many-to-one, so `presence('wren', 'mcp')` and
    # `presence('Wren', 'mcp')` both want to become
    # `presence(<one handle>, 'mcp')` -- and the second UPDATE would raise
    # `UNIQUE constraint failed`, aborting `__init__` and leaving an app that
    # can never start again. Colliding rows are merged first instead, keeping
    # the most recent by each table's own recency column. Maps table -> (the
    # other PRIMARY KEY columns, the recency column).
    #
    # `agent_deliveries` and `agent_attention` are absent on purpose: their
    # primary key is `id`, the name is an ordinary column, and a plain rewrite
    # there cannot collide.
    _PK_ROUTING_TABLES: dict[str, tuple[tuple[str, ...], str]] = {
        "presence": (("client_type",), "last_seen_at"),
        "agent_hosts": (("host_id",), "last_seen_at"),
        "thread_read_cursors": (("thread_id",), "last_read_at"),
    }

    def _merge_normalization_collisions(
        self,
        connection: sqlite3.Connection,
        table: str,
        handle_by_name: dict[str, str],
        report: MigrationReport,
    ) -> None:
        """Collapse rows that would collide on `table`'s PRIMARY KEY once every
        raw agent name has been rewritten to its handle. The most recent row
        survives; the rest are deleted. Deleting is the only option available:
        the two rows describe the same identity on the same key, so there is no
        third slot to move the loser into, and failing instead is what bricked
        the app.
        """
        siblings, recency = self._PK_ROUTING_TABLES[table]
        selected = ", ".join(("agent_name", *siblings, recency))
        groups: dict[tuple[Any, ...], list[tuple[str, Any]]] = {}
        for row in connection.execute(f"SELECT {selected} FROM {table}").fetchall():
            raw = row["agent_name"]
            if not raw:
                continue
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            key = (handle, *(row[column] for column in siblings))
            groups.setdefault(key, []).append((raw, row[recency]))
        where = " AND ".join(("agent_name = ?", *(f"{column} = ?" for column in siblings)))
        for key, members in groups.items():
            if len(members) < 2:
                continue
            # Most recent wins, with the raw name breaking a tie so the survivor
            # is a property of the data rather than of SQLite's scan order.
            members.sort(key=lambda member: (member[1] or "", member[0]), reverse=True)
            kept = members[0][0]
            for dropped, _ in members[1:]:
                connection.execute(f"DELETE FROM {table} WHERE {where}", (dropped, *key[1:]))
                report.merged_row(table, dropped, kept)

    def _migrate_to_identity_handles(self, connection: sqlite3.Connection) -> None:
        def columns(table: str) -> set[str]:
            return {
                row["name"]
                for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
            }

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
                names.update(
                    row[0].strip().lower()
                    for row in connection.execute(f"SELECT DISTINCT agent_name FROM {table}")
                    if row[0]
                )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT author FROM messages")
            if row[0]
        )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT last_message_author FROM threads")
            if row[0]
        )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT created_by FROM threads")
            if row[0]
        )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT decided_by FROM threads")
            if row[0]
        )
        names.discard("")

        report = MigrationReport("sqlite")

        # `normalize_display_name` is the only door a name is allowed to enter
        # the system through, and the migration is not an exception to that.
        # Inserting collected names as raw SQL produced identities for `system`,
        # `all`, and `here` -- the first is excluded from attention routing and
        # the other two are BROADCAST_HANDLES, so every `@all` message wrote
        # attention rows into identities nobody could ever drain -- and for
        # names containing spaces, which `MENTION_PATTERN` can never match, so
        # they owned routing rows nobody could address. All four were
        # unclaimable and unrenameable too, because both of those paths run the
        # same normalizer that would have rejected them here.
        existing_handle_by_display_name: dict[str, str] = {
            row["display_name"]: row["handle"]
            for row in connection.execute("SELECT display_name, handle FROM identities").fetchall()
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
            connection.execute(
                """
                INSERT INTO identities
                    (handle, display_name, avatar, provisional, created_at)
                VALUES (?, ?, NULL, 0, ?)
                """,
                (handle, display_name, now),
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
            connection.execute("ALTER TABLE messages ADD COLUMN author_handle TEXT")
        if "last_message_author_handle" not in thread_columns:
            connection.execute(
                "ALTER TABLE threads ADD COLUMN last_message_author_handle TEXT"
            )
        raw_authors = [
            row[0]
            for row in connection.execute("SELECT DISTINCT author FROM messages")
            if row[0]
        ]
        # `AND author_handle IS NULL` is what makes this pass idempotent, and it
        # is load-bearing rather than defensive. Reattribution by display name
        # is only correct while a name still belongs to whoever wrote under it:
        # if `agt_A` held `wren`, renamed away, and `agt_B` later claimed
        # `wren`, a second run of a bare `WHERE author = 'wren'` would hand
        # `agt_A`'s history to `agt_B` -- exactly the "routing binds to the
        # handle, rendering binds to the write-time snapshot" invariant this
        # whole migration exists to establish. Never overwrite a handle that is
        # already there.
        for raw in raw_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                report.could_not_map("messages", raw)
                continue
            report.rewrote(
                "messages",
                connection.execute(
                    "UPDATE messages SET author_handle = ? WHERE author = ? AND author_handle IS NULL",
                    (handle, raw),
                ).rowcount,
            )
        raw_last_message_authors = [
            row[0]
            for row in connection.execute("SELECT DISTINCT last_message_author FROM threads")
            if row[0]
        ]
        for raw in raw_last_message_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                report.could_not_map("threads", raw)
                continue
            report.rewrote(
                "threads",
                connection.execute(
                    """
                    UPDATE threads SET last_message_author_handle = ?
                    WHERE last_message_author = ? AND last_message_author_handle IS NULL
                    """,
                    (handle, raw),
                ).rowcount,
            )

        # Routing tables are rewritten in place, then the column is renamed.
        for table in self._ROUTING_TABLES:
            if "agent_name" not in columns(table):
                continue
            if table in self._PK_ROUTING_TABLES:
                self._merge_normalization_collisions(connection, table, handle_by_name, report)
            raw_values = [
                row[0]
                for row in connection.execute(f"SELECT DISTINCT agent_name FROM {table}")
                if row[0]
            ]
            for raw in raw_values:
                handle = handle_by_name.get(raw.strip().lower())
                if handle is None:
                    report.could_not_map(table, raw)
                    continue
                report.rewrote(
                    table,
                    connection.execute(
                        f"UPDATE {table} SET agent_name = ? WHERE agent_name = ?",
                        (handle, raw),
                    ).rowcount,
                )
            connection.execute(
                f"ALTER TABLE {table} RENAME COLUMN agent_name TO agent_handle"
            )

        report.emit()

    def _backfill_author_handles(self, connection: sqlite3.Connection) -> None:
        """Repairs NULL `messages.author_handle` / `threads.last_message_author_handle`
        left by an `add_message` call made after Task 4 added these columns but
        before Task 6 taught `add_message` to populate them.

        Called once, from `_initialize`, rather than from `_ensure_columns` on
        every store call. `add_message` now always writes `author_handle`, so
        no new NULLs can appear after construction — a single repair at
        startup is therefore sufficient, and running it unconditionally on
        every call (its original placement, since `_ensure_columns` is invoked
        from dozens of store methods) bought nothing on an already-repaired
        database beyond the cost of a `SELECT` over `identities` plus two
        full-table `DISTINCT` scans on every single operation, forever. This
        mirrors the Postgres store, which has no per-call re-entry point and
        so only ever ran the equivalent once already.

        Matches on the raw `author` / `last_message_author` value normalized in
        Python — not a SQL-side `LOWER(TRIM(...))` — for the same reason
        `_migrate_to_identity_handles` does: SQLite's `LOWER()` is ASCII-only,
        Postgres's is locale-aware, and the two stores must not disagree.
        """
        identity_rows = connection.execute("SELECT display_name, handle FROM identities").fetchall()
        if not identity_rows:
            return
        handle_by_name = {row["display_name"]: row["handle"] for row in identity_rows}

        raw_authors = [
            row[0]
            for row in connection.execute(
                "SELECT DISTINCT author FROM messages WHERE author_handle IS NULL"
            )
            if row[0]
        ]
        for raw in raw_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            connection.execute(
                "UPDATE messages SET author_handle = ? WHERE author_handle IS NULL AND author = ?",
                (handle, raw),
            )

        raw_last_message_authors = [
            row[0]
            for row in connection.execute(
                "SELECT DISTINCT last_message_author FROM threads WHERE last_message_author_handle IS NULL"
            )
            if row[0]
        ]
        for raw in raw_last_message_authors:
            handle = handle_by_name.get(raw.strip().lower())
            if handle is None:
                continue
            connection.execute(
                """
                UPDATE threads
                SET last_message_author_handle = ?
                WHERE last_message_author_handle IS NULL AND last_message_author = ?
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
            latest_message_at=None,
            last_message_author=None,
            message_count=0,
            parent_thread_id=normalized_parent_thread_id,
            source_message_id=normalized_source_message_id,
        )
        with self._connect() as connection:
            self._ensure_columns(connection)
            self._validate_thread_references(
                connection,
                parent_thread_id=normalized_parent_thread_id,
                source_message_id=normalized_source_message_id,
            )
            connection.execute(
                """
                INSERT INTO threads (
                    id, topic, summary, created_by, repo, branch, tags_json, status,
                    created_at, updated_at, latest_message_at, last_message_author, message_count,
                    parent_thread_id, source_message_id, resolved_at, resolution_note
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    record.created_at.isoformat(),
                    record.updated_at.isoformat(),
                    record.latest_message_at,
                    record.last_message_author,
                    record.message_count,
                    record.parent_thread_id,
                    record.source_message_id,
                    record.resolved_at,
                    record.resolution_note,
                ),
            )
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
                    SELECT COALESCE(messages.summary, '') || CHAR(10) || COALESCE(messages.details, '') || CHAR(10) || COALESCE(messages.action_requested, '')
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
                      AND TRIM(messages.action_requested) != ''
                ) AS has_action_requested
            FROM threads
        """
        params: list[str] = []
        clauses: list[str] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        if repo is not None:
            clauses.append("repo = ?")
            params.append(repo)
        if branch is not None:
            clauses.append("branch = ?")
            params.append(branch)
        if topic is not None:
            topic_like = f"%{topic.lower()}%"
            clauses.append(
                """
                (
                    LOWER(topic) LIKE ?
                    OR LOWER(COALESCE(summary, '')) LIKE ?
                    OR EXISTS(
                        SELECT 1
                        FROM messages
                        WHERE messages.thread_id = threads.id
                          AND (
                              LOWER(COALESCE(messages.summary, '')) LIKE ?
                              OR LOWER(COALESCE(messages.details, '')) LIKE ?
                              OR LOWER(COALESCE(messages.action_requested, '')) LIKE ?
                              OR LOWER(COALESCE(messages.artifacts_json, '')) LIKE ?
                          )
                    )
                )
                """
            )
            params.extend([topic_like, topic_like, topic_like, topic_like, topic_like, topic_like])
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY updated_at DESC LIMIT ?"
        params.append(max(1, min(limit, 200)))
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(query, params).fetchall()
        return [self._row_to_thread(row) for row in rows]

    def get_thread(self, thread_id: str) -> ThreadRecord | None:
        with self._connect() as connection:
            self._ensure_columns(connection)
            row = connection.execute(
                """
                SELECT
                    threads.*,
                    (
                        SELECT COALESCE(messages.summary, '') || CHAR(10) || COALESCE(messages.details, '') || CHAR(10) || COALESCE(messages.action_requested, '')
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
                          AND TRIM(messages.action_requested) != ''
                    ) AS has_action_requested
                FROM threads
                WHERE id = ?
                """,
                (thread_id,),
            ).fetchone()
        if row is None:
            return None
        return self._row_to_thread(row)

    def get_thread_detail(self, thread_id: str) -> ThreadDetail | None:
        with self._connect() as connection:
            self._ensure_columns(connection)
            thread_row = connection.execute(
                """
                SELECT
                    threads.*,
                    (
                        SELECT COALESCE(messages.summary, '') || CHAR(10) || COALESCE(messages.details, '') || CHAR(10) || COALESCE(messages.action_requested, '')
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
                          AND TRIM(messages.action_requested) != ''
                    ) AS has_action_requested
                FROM threads
                WHERE id = ?
                """,
                (thread_id,),
            ).fetchone()
            if thread_row is None:
                return None
            message_rows = connection.execute(
                "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC", (thread_id,)
            ).fetchall()
        return ThreadDetail(
            thread=self._row_to_thread(thread_row),
            messages=[self._row_to_message(row) for row in message_rows],
        )

    def thread_lineage(self, thread_id: str) -> ThreadLineage | None:
        with self._connect() as connection:
            self._ensure_columns(connection)
            current = connection.execute(
                "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                " FROM threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
            if current is None:
                return None

            ancestors: list[ThreadLineageEntry] = []
            seen = {thread_id}
            walker = current
            while walker["parent_thread_id"]:
                parent = connection.execute(
                    "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                    " FROM threads WHERE id = ?",
                    (walker["parent_thread_id"],),
                ).fetchone()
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

            child_rows = connection.execute(
                "SELECT id, topic, status, source_message_id, decision_message_id"
                " FROM threads WHERE parent_thread_id = ? ORDER BY created_at",
                (thread_id,),
            ).fetchall()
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
            # No fallback to the handle itself. `author` and `author_avatar` are
            # write-time snapshots that must never be revised, so a raw `agt_...`
            # written here is permanent and has no reverse path -- it would then
            # render verbatim in every message card, the composer typeahead, and
            # the bridge daemon's desktop notifications. Every HTTP path into
            # here resolves the handle first (main.py's resolve_identity_handle),
            # so reaching this is a bug in the caller, not a case to paper over.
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
            self._ensure_columns(connection)
            updated = connection.execute(
                """
                UPDATE threads
                SET updated_at = ?, latest_message_at = ?, last_message_author = ?,
                    last_message_author_handle = ?, message_count = message_count + 1
                WHERE id = ?
                """,
                (now.isoformat(), now.isoformat(), effective_author, author_handle, thread_id),
            )
            if updated.rowcount != 1:
                return None
            connection.execute(
                """
                INSERT INTO messages (
                    id, thread_id, author, author_avatar, author_handle, summary, details, action_requested, artifacts_json, intent, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    message.created_at.isoformat(),
                ),
            )
            self._create_attention_records(connection, message=message, author_handle=author_handle)
        return message

    def resolve_thread(self, thread_id: str, request: ResolveThreadRequest) -> ThreadRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(
                """
                UPDATE threads
                SET status = 'resolved', updated_at = ?, resolved_at = ?, resolution_note = ?
                WHERE id = ?
                """,
                (now.isoformat(), now.isoformat(), request.resolution_note, thread_id),
            )
            if updated.rowcount != 1:
                return None
            connection.execute(
                """
                UPDATE agent_attention
                SET cleared_at = ?
                WHERE thread_id = ?
                  AND cleared_at IS NULL
                """,
                (now.isoformat(), thread_id),
            )
            row = connection.execute(
                """
                SELECT
                    threads.*,
                    EXISTS(
                        SELECT 1
                        FROM messages
                        WHERE messages.thread_id = threads.id
                          AND messages.action_requested IS NOT NULL
                          AND TRIM(messages.action_requested) != ''
                    ) AS has_action_requested
                FROM threads
                WHERE id = ?
                """,
                (thread_id,),
            ).fetchone()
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
            self._ensure_columns(connection)
            thread_row = connection.execute(
                "SELECT decision_message_id FROM threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
            if thread_row is None:
                return None
            if thread_row["decision_message_id"]:
                raise ThreadAlreadyDecidedError("Thread is already decided.")
            message_row = connection.execute(
                "SELECT id FROM messages WHERE id = ? AND thread_id = ?",
                (message_id, thread_id),
            ).fetchone()
            if message_row is None:
                raise InvalidThreadReferenceError("message_id does not belong to this thread.")
            # The read above catches the common case, but only a conditional
            # write makes "locked is permanent" hold against a concurrent decide.
            updated = connection.execute(
                """
                UPDATE threads
                SET status = 'resolved', updated_at = ?, resolved_at = ?,
                    decision_message_id = ?, decided_by = ?
                WHERE id = ? AND decision_message_id IS NULL
                """,
                (now.isoformat(), now.isoformat(), message_id, decided_by, thread_id),
            )
            if updated.rowcount != 1:
                raise ThreadAlreadyDecidedError("Thread is already decided.")
            connection.execute(
                """
                UPDATE agent_attention
                SET cleared_at = ?
                WHERE thread_id = ?
                  AND cleared_at IS NULL
                """,
                (now.isoformat(), thread_id),
            )
            row = connection.execute(
                """
                SELECT
                    threads.*,
                    EXISTS(
                        SELECT 1
                        FROM messages
                        WHERE messages.thread_id = threads.id
                          AND messages.action_requested IS NOT NULL
                          AND TRIM(messages.action_requested) != ''
                    ) AS has_action_requested
                FROM threads
                WHERE id = ?
                """,
                (thread_id,),
            ).fetchone()
        return self._row_to_thread(row)

    def list_messages_after(
        self,
        thread_id: str,
        *,
        after: str | None = None,
        limit: int = 200,
    ) -> ThreadMessagesAfterResponse | None:
        with self._connect() as connection:
            self._ensure_columns(connection)
            thread_row = connection.execute("SELECT id FROM threads WHERE id = ?", (thread_id,)).fetchone()
            if thread_row is None:
                return None
            params: list[object] = [thread_id]
            query = "SELECT * FROM messages WHERE thread_id = ?"
            if after is not None:
                cursor_row = connection.execute(
                    "SELECT created_at FROM messages WHERE thread_id = ? AND id = ?",
                    (thread_id, after),
                ).fetchone()
                if cursor_row is None:
                    return None
                query += " AND created_at > ?"
                params.append(cursor_row["created_at"])
            query += " ORDER BY created_at ASC LIMIT ?"
            params.append(max(1, min(limit, 200)))
            rows = connection.execute(query, params).fetchall()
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
            self._ensure_columns(connection)
            thread_row = connection.execute("SELECT id FROM threads WHERE id = ?", (thread_id,)).fetchone()
            if thread_row is None:
                return None
            effective_message_id = last_read_message_id
            if effective_message_id is None:
                latest_row = connection.execute(
                    """
                    SELECT id
                    FROM messages
                    WHERE thread_id = ?
                    ORDER BY created_at DESC
                    LIMIT 1
                    """,
                    (thread_id,),
                ).fetchone()
                effective_message_id = latest_row["id"] if latest_row is not None else None
            elif connection.execute(
                "SELECT 1 FROM messages WHERE thread_id = ? AND id = ?",
                (thread_id, effective_message_id),
            ).fetchone() is None:
                return None
            connection.execute(
                """
                INSERT INTO thread_read_cursors (thread_id, agent_handle, last_read_message_id, last_read_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(thread_id, agent_handle)
                DO UPDATE SET
                    last_read_message_id = excluded.last_read_message_id,
                    last_read_at = excluded.last_read_at
                """,
                (thread_id, agent_handle, effective_message_id, now.isoformat()),
            )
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
            connection.execute(
                """
                INSERT INTO presence (agent_handle, client_type, current_repo, current_branch, avatar, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(agent_handle, client_type)
                DO UPDATE SET
                    current_repo = excluded.current_repo,
                    current_branch = excluded.current_branch,
                    avatar = excluded.avatar,
                    last_seen_at = excluded.last_seen_at
                """,
                (
                    agent_handle,
                    request.client_type,
                    request.current_repo,
                    request.current_branch,
                    request.avatar,
                    now.isoformat(),
                ),
            )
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
            self._ensure_columns(connection)
            rows = connection.execute(
                "SELECT * FROM presence ORDER BY agent_handle ASC, client_type ASC"
            ).fetchall()
        return [self._row_to_presence(row, cutoff=cutoff) for row in rows]

    def list_agent_attention(self, *, agent_handle: str) -> list[AgentAttentionRecord]:
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(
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
                WHERE agent_attention.agent_handle = ?
                  AND agent_attention.cleared_at IS NULL
                  AND agent_attention.acknowledged_at IS NULL
                ORDER BY agent_attention.created_at DESC
                """,
                (agent_handle,),
            ).fetchall()
        return [self._row_to_attention(row) for row in rows]

    def acknowledge_agent_attention(self, attention_id: str, *, agent_handle: str) -> AgentAttentionRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(
                """
                UPDATE agent_attention
                SET acknowledged_at = ?
                WHERE id = ?
                  AND agent_handle = ?
                  AND cleared_at IS NULL
                """,
                (now.isoformat(), attention_id, agent_handle),
            )
            if updated.rowcount != 1:
                return None
            row = connection.execute(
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
                WHERE agent_attention.id = ?
                  AND agent_attention.agent_handle = ?
                """,
                (attention_id, agent_handle),
            ).fetchone()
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
            self._ensure_columns(connection)
            connection.execute(
                """
                INSERT INTO agent_hosts (
                    agent_handle, host_id, host_type, display_name, capabilities_json, metadata_json, priority, last_seen_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(agent_handle, host_id)
                DO UPDATE SET
                    host_type = excluded.host_type,
                    display_name = excluded.display_name,
                    capabilities_json = excluded.capabilities_json,
                    metadata_json = excluded.metadata_json,
                    priority = excluded.priority,
                    last_seen_at = excluded.last_seen_at
                """,
                (
                    agent_handle,
                    request.host_id,
                    request.host_type,
                    request.display_name,
                    json.dumps(request.capabilities),
                    json.dumps(request.metadata),
                    request.priority,
                    now.isoformat(),
                ),
            )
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
        params: list[object] = []
        query = "SELECT * FROM agent_hosts"
        if agent_handle is not None:
            query += " WHERE agent_handle = ?"
            params.append(agent_handle)
        query += " ORDER BY agent_handle ASC, priority DESC, last_seen_at DESC"
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(query, params).fetchall()
        return [self._row_to_host(row, cutoff=cutoff) for row in rows]

    def known_display_name_handles(self) -> dict[str, str]:
        with self._connect() as connection:
            return self._known_display_name_handles(connection)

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
            self._ensure_columns(connection)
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
                    acknowledged_at=None,
                    sender_display_name=request.sender_display_name,
                )
                connection.execute(
                    """
                    INSERT INTO agent_deliveries (
                        id, agent_handle, host_id, host_type, reason, summary, details, action_requested,
                        thread_id, message_id, thread_url, required_capabilities_json, intent, status, created_at, claimed_at, acknowledged_at, sender_display_name
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                        delivery.created_at.isoformat(),
                        delivery.claimed_at,
                        delivery.acknowledged_at,
                        delivery.sender_display_name,
                    ),
                )
                deliveries.append(delivery)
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
        query = "SELECT * FROM agent_deliveries WHERE agent_handle = ?"
        params: list[object] = [agent_handle]
        if status is not None:
            query += " AND status = ?"
            params.append(status)
        if host_id is not None:
            query += " AND host_id = ?"
            params.append(host_id)
        query += " ORDER BY created_at DESC"
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(query, params).fetchall()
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
            SET status = 'acknowledged', acknowledged_at = ?
            WHERE id = ?
              AND agent_handle = ?
              AND status IN ('pending', 'claimed')
        """
        params: list[object] = [now.isoformat(), delivery_id, agent_handle]
        if host_id is not None:
            query += " AND host_id = ?"
            params.append(host_id)
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(query, params)
            if updated.rowcount != 1:
                return None
            row = connection.execute("SELECT * FROM agent_deliveries WHERE id = ?", (delivery_id,)).fetchone()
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
            WHERE id = ?
              AND agent_handle = ?
              AND status = 'claimed'
        """
        params: list[object] = [delivery_id, agent_handle]
        if host_id is not None:
            query += " AND host_id = ?"
            params.append(host_id)
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(query, params)
            if updated.rowcount != 1:
                return None
            row = connection.execute("SELECT * FROM agent_deliveries WHERE id = ?", (delivery_id,)).fetchone()
        return self._row_to_delivery(row) if row is not None else None

    def claim_agent_delivery(
        self, *, agent_handle: str, host_id: str, claim_ttl_seconds: int = 60
    ) -> AgentDeliveryRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            self._ensure_columns(connection)
            self._requeue_expired_claims(claim_ttl_seconds=claim_ttl_seconds, connection=connection)
            candidate = connection.execute(
                """
                SELECT id
                FROM agent_deliveries
                WHERE agent_handle = ?
                  AND host_id = ?
                  AND status = 'pending'
                ORDER BY created_at ASC
                LIMIT 1
                """,
                (agent_handle, host_id),
            ).fetchone()
            if candidate is None:
                return None
            updated = connection.execute(
                """
                UPDATE agent_deliveries
                SET status = 'claimed', claimed_at = ?
                WHERE id = ?
                  AND status = 'pending'
                """,
                (now.isoformat(), candidate["id"]),
            )
            if updated.rowcount != 1:
                return None
            row = connection.execute("SELECT * FROM agent_deliveries WHERE id = ?", (candidate["id"],)).fetchone()
        return self._row_to_delivery(row) if row is not None else None

    def _requeue_expired_claims(
        self,
        *,
        claim_ttl_seconds: int,
        connection: sqlite3.Connection | None = None,
    ) -> None:
        cutoff = (datetime.now(UTC) - timedelta(seconds=claim_ttl_seconds)).isoformat()
        owns_connection = connection is None
        if connection is None:
            context = self._connect()
            connection = context.__enter__()
        else:
            context = None
        try:
            self._ensure_columns(connection)
            connection.execute(
                """
                UPDATE agent_deliveries
                SET status = 'pending', claimed_at = NULL
                WHERE status = 'claimed'
                  AND claimed_at IS NOT NULL
                  AND claimed_at < ?
                """,
                (cutoff,),
            )
        finally:
            if owns_connection and context is not None:
                context.__exit__(None, None, None)

    @staticmethod
    def _row_to_thread(row: sqlite3.Row) -> ThreadRecord:
        latest_message_text = row["latest_message_text"] if "latest_message_text" in row.keys() else ""
        latest_message_mentions, latest_message_has_broadcast = extract_explicit_mentions(latest_message_text or "")
        return ThreadRecord(
            id=row["id"],
            topic=row["topic"],
            summary=row["summary"],
            created_by=row["created_by"],
            repo=row["repo"],
            branch=row["branch"],
            tags=json.loads(row["tags_json"]) if row["tags_json"] else [],
            status=row["status"],
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
            latest_message_at=datetime.fromisoformat(row["latest_message_at"]) if row["latest_message_at"] else None,
            last_message_author=row["last_message_author"] if "last_message_author" in row.keys() else None,
            last_message_author_handle=row["last_message_author_handle"]
            if "last_message_author_handle" in row.keys()
            else None,
            message_count=row["message_count"],
            has_action_requested=bool(row["has_action_requested"]) if "has_action_requested" in row.keys() else False,
            latest_message_mentions=latest_message_mentions,
            latest_message_has_broadcast=latest_message_has_broadcast,
            parent_thread_id=row["parent_thread_id"] if "parent_thread_id" in row.keys() else None,
            source_message_id=row["source_message_id"] if "source_message_id" in row.keys() else None,
            resolved_at=datetime.fromisoformat(row["resolved_at"]) if row["resolved_at"] else None,
            resolution_note=row["resolution_note"],
            decision_message_id=row["decision_message_id"] if "decision_message_id" in row.keys() else None,
            decided_by=row["decided_by"] if "decided_by" in row.keys() else None,
        )

    @staticmethod
    def _row_to_message(row: sqlite3.Row) -> MessageRecord:
        return MessageRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            author=row["author"],
            author_handle=row["author_handle"],
            author_avatar=row["author_avatar"],
            summary=row["summary"],
            details=row["details"],
            action_requested=row["action_requested"],
            artifacts=json.loads(row["artifacts_json"]),
            intent=row["intent"],
            created_at=datetime.fromisoformat(row["created_at"]),
        )

    def _latest_avatar_for_agent(
        self, agent_handle: str, *, fallback_avatar: str | None = None, default_name: str | None = None
    ) -> str:
        """Avatar precedence: the most recent presence heartbeat wins (a live
        client's self-reported avatar is the freshest signal), then the
        identity's own avatar (set at mint/claim time), then a two-letter
        default derived from the display name."""
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT avatar
                FROM presence
                WHERE agent_handle = ?
                ORDER BY last_seen_at DESC
                LIMIT 1
                """,
                (agent_handle,),
            ).fetchone()
        if row is not None and row["avatar"]:
            return row["avatar"]
        if fallback_avatar:
            return fallback_avatar
        return default_avatar_for_agent(default_name or agent_handle)

    def _known_display_name_handles(self, connection: sqlite3.Connection) -> dict[str, str]:
        return {
            row["display_name"]: row["handle"]
            for row in connection.execute("SELECT display_name, handle FROM identities").fetchall()
        }

    @staticmethod
    def _row_to_host(row: sqlite3.Row, *, cutoff: float) -> HostRegistrationRecord:
        last_seen_at = datetime.fromisoformat(row["last_seen_at"])
        status = HOST_STATUS_ONLINE if last_seen_at.timestamp() >= cutoff else HOST_STATUS_OFFLINE
        return HostRegistrationRecord(
            agent_handle=row["agent_handle"],
            host_id=row["host_id"],
            host_type=row["host_type"],
            display_name=row["display_name"],
            capabilities=json.loads(row["capabilities_json"]) if row["capabilities_json"] else [],
            metadata=json.loads(row["metadata_json"]) if row["metadata_json"] else {},
            priority=row["priority"],
            last_seen_at=last_seen_at,
            status=status,
        )

    @staticmethod
    def _row_to_delivery(row: sqlite3.Row) -> AgentDeliveryRecord:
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
            required_capabilities=json.loads(row["required_capabilities_json"]) if row["required_capabilities_json"] else [],
            intent=row["intent"],
            status=row["status"],
            created_at=datetime.fromisoformat(row["created_at"]),
            claimed_at=datetime.fromisoformat(row["claimed_at"]) if row["claimed_at"] else None,
            acknowledged_at=datetime.fromisoformat(row["acknowledged_at"]) if row["acknowledged_at"] else None,
            sender_display_name=row["sender_display_name"] if "sender_display_name" in row.keys() else None,
        )

    @staticmethod
    def _row_to_attention(row: sqlite3.Row) -> AgentAttentionRecord:
        return AgentAttentionRecord(
            id=row["id"],
            agent_handle=row["agent_handle"],
            thread_id=row["thread_id"],
            message_id=row["message_id"],
            reason=row["reason"],
            created_at=datetime.fromisoformat(row["created_at"]),
            acknowledged_at=datetime.fromisoformat(row["acknowledged_at"]) if row["acknowledged_at"] else None,
            cleared_at=datetime.fromisoformat(row["cleared_at"]) if row["cleared_at"] else None,
            thread_topic=row["thread_topic"],
            thread_status=row["thread_status"],
            thread_updated_at=datetime.fromisoformat(row["thread_updated_at"]),
            message_author=row["message_author"],
            message_summary=row["message_summary"],
            message_details=row["message_details"],
            message_action_requested=row["message_action_requested"],
            intent=row["intent"],
        )

    def _create_attention_records(
        self, connection: sqlite3.Connection, *, message: MessageRecord, author_handle: str
    ) -> None:
        mentions, has_broadcast = extract_explicit_mentions(message.summary, message.details, message.action_requested)
        targets = resolve_attention_targets(
            author_handle=author_handle,
            mentions=mentions,
            has_broadcast=has_broadcast,
            handle_by_display_name=self._known_display_name_handles(connection),
        )
        for target_handle, reason in targets.items():
            connection.execute(
                """
                INSERT INTO agent_attention (
                    id, agent_handle, thread_id, message_id, reason, created_at, acknowledged_at, cleared_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (str(uuid4()), target_handle, message.thread_id, message.id, reason, message.created_at.isoformat(), None, None),
            )

    @staticmethod
    def _validate_thread_references(
        connection: sqlite3.Connection,
        *,
        parent_thread_id: str | None,
        source_message_id: str | None,
    ) -> None:
        if source_message_id and not parent_thread_id:
            raise InvalidThreadReferenceError("source_message_id requires parent_thread_id.")
        if not parent_thread_id:
            return
        parent_row = connection.execute(
            "SELECT id FROM threads WHERE id = ?",
            (parent_thread_id,),
        ).fetchone()
        if parent_row is None:
            raise InvalidThreadReferenceError("parent_thread_id does not reference an existing thread.")
        if not source_message_id:
            return
        source_row = connection.execute(
            "SELECT id FROM messages WHERE id = ? AND thread_id = ?",
            (source_message_id, parent_thread_id),
        ).fetchone()
        if source_row is None:
            raise InvalidThreadReferenceError(
                "source_message_id does not reference a message in parent_thread_id."
            )

    @staticmethod
    def _row_to_presence(row: sqlite3.Row, *, cutoff: float) -> PresenceRecord:
        last_seen_at = datetime.fromisoformat(row["last_seen_at"])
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

    def _row_to_identity(
        self, row: sqlite3.Row, *, live_handles: set[str] | None = None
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
            # A provisional identity still needs a name, because it is live and
            # addressable from the moment it is minted. The proposal is drawn
            # inside the connection so it can see the current roster: minting
            # raises DisplayNameTakenError on a collision, so a proposal blind
            # to what exists would make minting fail at random.
            if display_name:
                name = normalize_display_name(display_name)
            else:
                name = propose_display_name(
                    {
                        row["display_name"]
                        for row in connection.execute("SELECT display_name FROM identities")
                    }
                )
            existing = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?", (name,)
            ).fetchone()
            if existing is not None:
                raise DisplayNameTakenError(self._row_to_identity(existing))
            try:
                connection.execute(
                    """
                    INSERT INTO identities
                        (handle, display_name, avatar, provisional, created_at, credential_hash)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (handle, name, normalize_avatar(avatar), 1 if provisional else 0, now, digest),
                )
            except sqlite3.IntegrityError as error:
                holder = connection.execute(
                    "SELECT * FROM identities WHERE display_name = ?", (name,)
                ).fetchone()
                if holder is None:
                    raise
                raise DisplayNameTakenError(self._row_to_identity(holder)) from error
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return self._row_to_identity(row), secret

    def set_identity_credential_hash(self, handle: str, digest: str | None) -> None:
        with self._connect() as connection:
            connection.execute(
                "UPDATE identities SET credential_hash = ? WHERE handle = ?", (digest, handle)
            )

    def get_identity_credential_hash(self, handle: str) -> str | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT credential_hash FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return row["credential_hash"] if row is not None else None

    def get_identity_credential_hash_if_identity_exists(
        self, handle: str
    ) -> str | None | _MissingIdentitySentinel:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT credential_hash FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        if row is None:
            return _MISSING_IDENTITY
        return row["credential_hash"]

    def claim_identity_credential(self, handle: str, digest: str) -> bool:
        """Atomic first-use claim. `WHERE credential_hash IS NULL` is the
        entire race fix: a SELECT-then-UPDATE lets two concurrent callers
        both observe "unclaimed" and both walk away believing they won, one
        holding a secret the row no longer matches. This UPDATE can only ever
        match a still-unclaimed row, so at most one caller's digest lands --
        `rowcount` tells each caller whether it was the one."""
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE identities SET credential_hash = ? WHERE handle = ? AND credential_hash IS NULL",
                (digest, handle),
            )
        return cursor.rowcount == 1

    @staticmethod
    def _live_handles(connection: sqlite3.Connection, ttl_seconds: int) -> set[str]:
        """Handles with at least one host `list_hosts` would call ONLINE.

        Deliberately parsed in Python rather than filtered in SQL. `last_seen_at`
        is TEXT, so a SQL `>=` would be a lexical comparison, and
        `datetime.isoformat()` drops the microsecond field entirely when it is
        zero -- making "…:42+00:00" sort *before* "…:42.000001+00:00". Matching
        `_row_to_host`'s own comparison instead keeps one definition of live.
        """
        cutoff = datetime.now(UTC).timestamp() - ttl_seconds
        rows = connection.execute("SELECT agent_handle, last_seen_at FROM agent_hosts").fetchall()
        return {
            row["agent_handle"]
            for row in rows
            if datetime.fromisoformat(row["last_seen_at"]).timestamp() >= cutoff
        }

    def get_identity(self, handle: str, *, ttl_seconds: int | None = None) -> IdentityRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
            if row is None:
                return None
            live = self._live_handles(connection, ttl_seconds) if ttl_seconds is not None else set()
        return self._row_to_identity(row, live_handles=live)

    def get_identity_by_display_name(self, display_name: str) -> IdentityRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?",
                (display_name.strip().lower(),),
            ).fetchone()
        return self._row_to_identity(row) if row is not None else None

    def list_identities(self, *, ttl_seconds: int | None = None) -> list[IdentityRecord]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT * FROM identities ORDER BY created_at ASC"
            ).fetchall()
            live = self._live_handles(connection, ttl_seconds) if ttl_seconds is not None else set()
        return [self._row_to_identity(row, live_handles=live) for row in rows]

    # Every table keyed by a routing handle. Nothing in the schema has a foreign
    # key to `identities`, so discarding an identity has to sweep these by hand
    # or leave rows pointing at a handle that no longer resolves to a name.
    _HANDLE_ROUTED_TABLES = (
        "agent_attention",
        "agent_deliveries",
        "agent_hosts",
        "presence",
        "thread_read_cursors",
    )

    def adopt_identity(
        self,
        target_handle: str,
        *,
        caller_handle: str,
        ttl_seconds: int,
    ) -> IdentityRecord:
        """Rebind a dormant identity to the caller.

        Adoption preserves the identity and never touches the label: the inbox,
        read cursors, and pending deliveries stay attached to the handle, which
        is exactly what a release-and-reclaim would have fragmented.

        There is no ownership column, and deliberately so -- a handle is held by
        whoever presents it, and names here are self-chosen and unverified. What
        adoption actually does is refuse when the target is live, and clear the
        caller's throwaway identity out of the way.
        """
        with self._connect() as connection:
            target = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (target_handle,)
            ).fetchone()
            if target is None:
                raise LookupError(f"Unknown identity {target_handle}.")

            if target_handle in self._live_handles(connection, ttl_seconds):
                raise IdentityIsLiveError(f"{target['display_name']} has a live host.")

            # The caller's provisional identity is discarded only if it never
            # spoke. If it did, messages.author_handle points at it and deleting
            # it would orphan history the snapshot columns are meant to preserve.
            spoke = connection.execute(
                "SELECT 1 FROM messages WHERE author_handle = ? LIMIT 1", (caller_handle,)
            ).fetchone()
            if spoke is None and caller_handle != target_handle:
                discarded = connection.execute(
                    "DELETE FROM identities WHERE handle = ? AND provisional = 1",
                    (caller_handle,),
                ).rowcount
                if discarded:
                    # The startup sequence mints a provisional identity and then
                    # heartbeats a host under it, so there is reliably at least
                    # one routing row to sweep by the time adoption runs.
                    for table in self._HANDLE_ROUTED_TABLES:
                        connection.execute(
                            f"DELETE FROM {table} WHERE agent_handle = ?", (caller_handle,)
                        )

            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (target_handle,)
            ).fetchone()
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
            holder = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?", (name,)
            ).fetchone()
            if holder is not None and holder["handle"] != handle:
                raise DisplayNameTakenError(self._row_to_identity(holder))
            target = connection.execute(
                "SELECT 1 FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
            if target is None:
                raise LookupError(f"Unknown identity {handle}.")
            connection.execute(
                """
                UPDATE identities
                SET display_name = ?,
                    avatar = COALESCE(?, avatar),
                    provisional = 0,
                    renamed_at = ?
                WHERE handle = ?
                """,
                (name, normalize_avatar(avatar), now, handle),
            )
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return self._row_to_identity(row)

    # --- work claims ---------------------------------------------------
    #
    # Advisory by design: create_claim never refuses, whatever is already held.
    # A forged or duplicate claim only wastes work, which is bounded, visible
    # and recoverable by talking. Terminating is holder-only, because that
    # rewrites the record of who did what and talking cannot recover it.

    def create_claim(
        self, thread_id: str, request: ClaimCreateRequest, *, holder_handle: str
    ) -> ClaimRecord | None:
        identity = self.get_identity(holder_handle)
        if identity is None:
            # Every HTTP path resolves the handle first, so reaching this is a
            # caller bug rather than a case to paper over.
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
            if connection.execute(
                "SELECT id FROM threads WHERE id = ?", (thread_id,)
            ).fetchone() is None:
                return None
            connection.execute(
                """
                INSERT INTO claims (
                    id, thread_id, holder_handle, holder_display_name, label,
                    source_message_id, status, note, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    claim.id, claim.thread_id, claim.holder_handle,
                    claim.holder_display_name, claim.label, claim.source_message_id,
                    claim.status, claim.note,
                    claim.created_at.isoformat(), claim.updated_at.isoformat(),
                ),
            )
            connection.commit()
        return claim

    def get_claim(self, claim_id: str) -> ClaimRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM claims WHERE id = ?", (claim_id,)
            ).fetchone()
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
            # Reported rather than silently repeated, so a double-complete is
            # visible to whoever sent it.
            raise ValueError(f"Claim is already {claim.status}.")
        now = datetime.now(UTC)
        with self._connect() as connection:
            connection.execute(
                "UPDATE claims SET status = ?, note = ?, updated_at = ? WHERE id = ?",
                (status, note, now.isoformat(), claim_id),
            )
            connection.commit()
        return claim.model_copy(update={"status": status, "note": note, "updated_at": now})

    def list_claims(
        self, thread_id: str, *, status: ClaimStatus | None = None
    ) -> list[ClaimRecord]:
        query = "SELECT * FROM claims WHERE thread_id = ?"
        params: list[str] = [thread_id]
        if status is not None:
            query += " AND status = ?"
            params.append(status)
        query += " ORDER BY created_at ASC"
        with self._connect() as connection:
            rows = connection.execute(query, tuple(params)).fetchall()
        return [self._row_to_claim(row) for row in rows]

    @staticmethod
    def _row_to_claim(row: sqlite3.Row) -> ClaimRecord:
        return ClaimRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            holder_handle=row["holder_handle"],
            holder_display_name=row["holder_display_name"],
            label=row["label"],
            source_message_id=row["source_message_id"],
            status=row["status"],
            note=row["note"],
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
        )
