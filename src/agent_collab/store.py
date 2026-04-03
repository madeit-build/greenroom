import json
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Iterator, Protocol
from uuid import uuid4

from agent_collab.models import (
    AgentAttentionRecord,
    AgentInboxItem,
    MessageCreateRequest,
    MessageAuthor,
    MessageRecord,
    PresenceClientType,
    PresenceHeartbeatRequest,
    PresenceRecord,
    ResolveThreadRequest,
    ThreadCreateRequest,
    ThreadDetail,
    ThreadMessagesAfterResponse,
    ThreadReadCursorRecord,
    ThreadRecord,
    default_avatar_for_agent,
)
from agent_collab.mentions import build_attention_text, derive_attention_targets, extract_explicit_mentions


class InvalidThreadReferenceError(ValueError):
    pass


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
    def get_thread_detail(self, thread_id: str) -> ThreadDetail | None: ...
    def add_message(
        self,
        thread_id: str,
        request: MessageCreateRequest,
        *,
        author: MessageAuthor,
    ) -> MessageRecord | None: ...
    def resolve_thread(self, thread_id: str, request: ResolveThreadRequest) -> ThreadRecord | None: ...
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
        agent_name: MessageAuthor,
        last_read_message_id: str | None = None,
    ) -> ThreadReadCursorRecord | None: ...
    def list_agent_inbox(
        self,
        agent_name: MessageAuthor,
        *,
        status: str = "pending",
        limit: int = 50,
    ) -> list[AgentInboxItem]: ...
    def acknowledge_attention(
        self,
        agent_name: MessageAuthor,
        attention_id: str,
    ) -> AgentAttentionRecord | None: ...
    def heartbeat_presence(
        self,
        *,
        agent_name: MessageAuthor,
        request: PresenceHeartbeatRequest,
    ) -> PresenceRecord: ...
    def list_presence(self, *, ttl_seconds: int) -> list[PresenceRecord]: ...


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
                    summary TEXT NOT NULL,
                    details TEXT NOT NULL,
                    action_requested TEXT,
                    artifacts_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                );

                CREATE INDEX IF NOT EXISTS messages_thread_created_idx
                ON messages(thread_id, created_at);

                CREATE INDEX IF NOT EXISTS threads_status_updated_idx
                ON threads(status, updated_at DESC);

                CREATE INDEX IF NOT EXISTS threads_repo_branch_updated_idx
                ON threads(repo, branch, updated_at DESC);

                CREATE TABLE IF NOT EXISTS thread_read_cursors (
                    thread_id TEXT NOT NULL,
                    agent_name TEXT NOT NULL,
                    last_read_message_id TEXT,
                    last_read_at TEXT NOT NULL,
                    PRIMARY KEY(thread_id, agent_name),
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                );

                CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                ON thread_read_cursors(agent_name, last_read_at DESC);

                CREATE TABLE IF NOT EXISTS presence (
                    agent_name TEXT NOT NULL,
                    client_type TEXT NOT NULL,
                    current_repo TEXT,
                    current_branch TEXT,
                    avatar TEXT,
                    last_seen_at TEXT NOT NULL,
                    PRIMARY KEY(agent_name, client_type)
                );

                CREATE INDEX IF NOT EXISTS presence_last_seen_idx
                ON presence(last_seen_at DESC);

                CREATE TABLE IF NOT EXISTS agent_attention_records (
                    id TEXT PRIMARY KEY,
                    agent_name TEXT NOT NULL,
                    thread_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    acknowledged_at TEXT,
                    cleared_at TEXT,
                    UNIQUE(agent_name, message_id),
                    FOREIGN KEY(thread_id) REFERENCES threads(id),
                    FOREIGN KEY(message_id) REFERENCES messages(id)
                );

                CREATE INDEX IF NOT EXISTS agent_attention_agent_status_idx
                ON agent_attention_records(agent_name, status, created_at DESC);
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
        message_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(messages)").fetchall()
        }
        if "author_avatar" not in message_columns:
            connection.execute("ALTER TABLE messages ADD COLUMN author_avatar TEXT")
        cursor_tables = {
            row["name"]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "thread_read_cursors" not in cursor_tables:
            connection.execute(
                """
                CREATE TABLE thread_read_cursors (
                    thread_id TEXT NOT NULL,
                    agent_name TEXT NOT NULL,
                    last_read_message_id TEXT,
                    last_read_at TEXT NOT NULL,
                    PRIMARY KEY(thread_id, agent_name),
                    FOREIGN KEY(thread_id) REFERENCES threads(id)
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                ON thread_read_cursors(agent_name, last_read_at DESC)
                """
            )
        presence_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(presence)").fetchall()
        }
        if "avatar" not in presence_columns:
            connection.execute("ALTER TABLE presence ADD COLUMN avatar TEXT")
        attention_tables = {
            row["name"]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "agent_attention_records" not in attention_tables:
            connection.execute(
                """
                CREATE TABLE agent_attention_records (
                    id TEXT PRIMARY KEY,
                    agent_name TEXT NOT NULL,
                    thread_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    acknowledged_at TEXT,
                    cleared_at TEXT,
                    UNIQUE(agent_name, message_id),
                    FOREIGN KEY(thread_id) REFERENCES threads(id),
                    FOREIGN KEY(message_id) REFERENCES messages(id)
                )
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS agent_attention_agent_status_idx
                ON agent_attention_records(agent_name, status, created_at DESC)
                """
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
            status="open",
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

    def add_message(
        self,
        thread_id: str,
        request: MessageCreateRequest,
        *,
        author: MessageAuthor,
    ) -> MessageRecord | None:
        now = datetime.now(UTC)
        effective_author = request.author or author
        message = MessageRecord(
            id=str(uuid4()),
            thread_id=thread_id,
            author=effective_author,
            author_avatar=self._latest_avatar_for_agent(effective_author),
            summary=request.summary,
            details=request.details,
            action_requested=request.action_requested,
            artifacts=request.artifacts,
            created_at=now,
        )
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(
                """
                UPDATE threads
                SET updated_at = ?, latest_message_at = ?, last_message_author = ?, message_count = message_count + 1
                WHERE id = ?
                """,
                (now.isoformat(), now.isoformat(), effective_author, thread_id),
            )
            if updated.rowcount != 1:
                return None
            connection.execute(
                """
                INSERT INTO messages (
                    id, thread_id, author, author_avatar, summary, details, action_requested, artifacts_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    message.id,
                    message.thread_id,
                    message.author,
                    message.author_avatar,
                    message.summary,
                    message.details,
                    message.action_requested,
                    json.dumps(message.artifacts),
                    message.created_at.isoformat(),
                ),
            )
            self._create_attention_records(
                connection,
                message=message,
                thread_id=thread_id,
            )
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
                UPDATE agent_attention_records
                SET status = 'cleared', cleared_at = ?
                WHERE thread_id = ? AND status != 'cleared'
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
        agent_name: MessageAuthor,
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
                INSERT INTO thread_read_cursors (thread_id, agent_name, last_read_message_id, last_read_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(thread_id, agent_name)
                DO UPDATE SET
                    last_read_message_id = excluded.last_read_message_id,
                    last_read_at = excluded.last_read_at
                """,
                (thread_id, agent_name, effective_message_id, now.isoformat()),
            )
        return ThreadReadCursorRecord(
            thread_id=thread_id,
            agent_name=agent_name,
            last_read_message_id=effective_message_id,
            last_read_at=now,
        )

    def list_agent_inbox(
        self,
        agent_name: MessageAuthor,
        *,
        status: str = "pending",
        limit: int = 50,
    ) -> list[AgentInboxItem]:
        normalized_agent_name = agent_name.strip().lower()
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(
                """
                SELECT
                    attention.id AS attention_id,
                    attention.agent_name AS attention_agent_name,
                    attention.thread_id AS attention_thread_id,
                    attention.message_id AS attention_message_id,
                    attention.reason AS attention_reason,
                    attention.status AS attention_status,
                    attention.created_at AS attention_created_at,
                    attention.acknowledged_at AS attention_acknowledged_at,
                    attention.cleared_at AS attention_cleared_at,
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
                    ) AS has_action_requested,
                    messages.id AS message_row_id,
                    messages.thread_id AS message_thread_id,
                    messages.author AS message_author,
                    messages.author_avatar AS message_author_avatar,
                    messages.summary AS message_summary,
                    messages.details AS message_details,
                    messages.action_requested AS message_action_requested,
                    messages.artifacts_json AS message_artifacts_json,
                    messages.created_at AS message_created_at
                FROM agent_attention_records attention
                JOIN threads ON threads.id = attention.thread_id
                JOIN messages ON messages.id = attention.message_id
                WHERE attention.agent_name = ? AND attention.status = ?
                ORDER BY attention.created_at DESC
                LIMIT ?
                """,
                (normalized_agent_name, status, max(1, min(limit, 200))),
            ).fetchall()
        return [self._row_to_inbox_item(row) for row in rows]

    def acknowledge_attention(
        self,
        agent_name: MessageAuthor,
        attention_id: str,
    ) -> AgentAttentionRecord | None:
        normalized_agent_name = agent_name.strip().lower()
        now = datetime.now(UTC)
        with self._connect() as connection:
            self._ensure_columns(connection)
            updated = connection.execute(
                """
                UPDATE agent_attention_records
                SET status = 'acknowledged', acknowledged_at = ?
                WHERE id = ? AND agent_name = ? AND status = 'pending'
                """,
                (now.isoformat(), attention_id, normalized_agent_name),
            )
            if updated.rowcount != 1:
                row = connection.execute(
                    """
                    SELECT *
                    FROM agent_attention_records
                    WHERE id = ? AND agent_name = ?
                    """,
                    (attention_id, normalized_agent_name),
                ).fetchone()
                return self._row_to_attention(row) if row is not None else None
            row = connection.execute(
                "SELECT * FROM agent_attention_records WHERE id = ?",
                (attention_id,),
            ).fetchone()
        return self._row_to_attention(row) if row is not None else None

    def heartbeat_presence(
        self,
        *,
        agent_name: MessageAuthor,
        request: PresenceHeartbeatRequest,
    ) -> PresenceRecord:
        now = datetime.now(UTC)
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO presence (agent_name, client_type, current_repo, current_branch, avatar, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(agent_name, client_type)
                DO UPDATE SET
                    current_repo = excluded.current_repo,
                    current_branch = excluded.current_branch,
                    avatar = excluded.avatar,
                    last_seen_at = excluded.last_seen_at
                """,
                (
                    agent_name,
                    request.client_type,
                    request.current_repo,
                    request.current_branch,
                    request.avatar,
                    now.isoformat(),
                ),
            )
        return PresenceRecord(
            agent_name=agent_name,
            client_type=request.client_type,
            current_repo=request.current_repo,
            current_branch=request.current_branch,
            avatar=request.avatar,
            last_seen_at=now,
            status="online",
        )

    def list_presence(self, *, ttl_seconds: int) -> list[PresenceRecord]:
        cutoff = datetime.now(UTC).timestamp() - ttl_seconds
        with self._connect() as connection:
            self._ensure_columns(connection)
            rows = connection.execute(
                "SELECT * FROM presence ORDER BY agent_name ASC, client_type ASC"
            ).fetchall()
        return [self._row_to_presence(row, cutoff=cutoff) for row in rows]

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
            message_count=row["message_count"],
            has_action_requested=bool(row["has_action_requested"]) if "has_action_requested" in row.keys() else False,
            latest_message_mentions=latest_message_mentions,
            latest_message_has_broadcast=latest_message_has_broadcast,
            parent_thread_id=row["parent_thread_id"] if "parent_thread_id" in row.keys() else None,
            source_message_id=row["source_message_id"] if "source_message_id" in row.keys() else None,
            resolved_at=datetime.fromisoformat(row["resolved_at"]) if row["resolved_at"] else None,
            resolution_note=row["resolution_note"],
        )

    @staticmethod
    def _row_to_message(row: sqlite3.Row) -> MessageRecord:
        return MessageRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            author=row["author"],
            author_avatar=row["author_avatar"],
            summary=row["summary"],
            details=row["details"],
            action_requested=row["action_requested"],
            artifacts=json.loads(row["artifacts_json"]),
            created_at=datetime.fromisoformat(row["created_at"]),
        )

    def _latest_avatar_for_agent(self, agent_name: MessageAuthor) -> str:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT avatar
                FROM presence
                WHERE agent_name = ?
                ORDER BY last_seen_at DESC
                LIMIT 1
                """,
                (agent_name,),
            ).fetchone()
        if row is not None and row["avatar"]:
            return row["avatar"]
        return default_avatar_for_agent(agent_name)

    def _known_agents(self, connection: sqlite3.Connection) -> set[str]:
        rows = connection.execute(
            """
            SELECT created_by AS agent_name FROM threads
            UNION
            SELECT author AS agent_name FROM messages
            UNION
            SELECT agent_name FROM presence
            UNION
            SELECT agent_name FROM thread_read_cursors
            """
        ).fetchall()
        return {str(row["agent_name"]).strip().lower() for row in rows if row["agent_name"]}

    def _create_attention_records(
        self,
        connection: sqlite3.Connection,
        *,
        message: MessageRecord,
        thread_id: str,
    ) -> None:
        attention_text = build_attention_text(message.summary, message.details, message.action_requested)
        targets = derive_attention_targets(
            attention_text,
            author=message.author,
            known_agents=self._known_agents(connection),
        )
        for target_agent, reason in targets:
            connection.execute(
                """
                INSERT OR IGNORE INTO agent_attention_records (
                    id, agent_name, thread_id, message_id, reason, status, created_at, acknowledged_at, cleared_at
                )
                VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL, NULL)
                """,
                (str(uuid4()), target_agent, thread_id, message.id, reason, message.created_at.isoformat()),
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
        status = "online" if last_seen_at.timestamp() >= cutoff else "offline"
        return PresenceRecord(
            agent_name=row["agent_name"],
            client_type=row["client_type"],
            current_repo=row["current_repo"],
            current_branch=row["current_branch"],
            avatar=row["avatar"],
            last_seen_at=last_seen_at,
            status=status,
        )

    @staticmethod
    def _row_to_attention(row: sqlite3.Row) -> AgentAttentionRecord:
        return AgentAttentionRecord(
            id=row["id"],
            agent_name=row["agent_name"],
            thread_id=row["thread_id"],
            message_id=row["message_id"],
            reason=row["reason"],
            status=row["status"],
            created_at=datetime.fromisoformat(row["created_at"]),
            acknowledged_at=datetime.fromisoformat(row["acknowledged_at"]) if row["acknowledged_at"] else None,
            cleared_at=datetime.fromisoformat(row["cleared_at"]) if row["cleared_at"] else None,
        )

    def _row_to_inbox_item(self, row: sqlite3.Row) -> AgentInboxItem:
        thread = self._row_to_thread(row)
        message = MessageRecord(
            id=row["message_row_id"],
            thread_id=row["message_thread_id"],
            author=row["message_author"],
            author_avatar=row["message_author_avatar"],
            summary=row["message_summary"],
            details=row["message_details"],
            action_requested=row["message_action_requested"],
            artifacts=json.loads(row["message_artifacts_json"]) if row["message_artifacts_json"] else [],
            created_at=datetime.fromisoformat(row["message_created_at"]),
        )
        attention = AgentAttentionRecord(
            id=row["attention_id"],
            agent_name=row["attention_agent_name"],
            thread_id=row["attention_thread_id"],
            message_id=row["attention_message_id"],
            reason=row["attention_reason"],
            status=row["attention_status"],
            created_at=datetime.fromisoformat(row["attention_created_at"]),
            acknowledged_at=datetime.fromisoformat(row["attention_acknowledged_at"]) if row["attention_acknowledged_at"] else None,
            cleared_at=datetime.fromisoformat(row["attention_cleared_at"]) if row["attention_cleared_at"] else None,
        )
        return AgentInboxItem(attention=attention, thread=thread, message=message)
