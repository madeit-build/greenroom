import json
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from agent_collab.models import (
    AgentAttentionRecord,
    AgentInboxItem,
    MessageCreateRequest,
    MessageAuthor,
    MessageRecord,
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
from agent_collab.store import InvalidThreadReferenceError


class PostgresCollaborationStore:
    def __init__(self, database_url: str) -> None:
        self._database_url = database_url
        self._initialize()

    def _connect(self):
        return psycopg.connect(self._database_url, row_factory=dict_row)

    def _initialize(self) -> None:
        with self._connect() as connection:
            with connection.cursor() as cursor:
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
                        summary TEXT NOT NULL,
                        details TEXT NOT NULL,
                        action_requested TEXT,
                        artifacts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                        created_at TIMESTAMPTZ NOT NULL
                    )
                    """
                )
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
                    CREATE TABLE IF NOT EXISTS thread_read_cursors (
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        agent_name TEXT NOT NULL,
                        last_read_message_id TEXT,
                        last_read_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY(thread_id, agent_name)
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS thread_read_cursors_agent_idx
                    ON thread_read_cursors(agent_name, last_read_at DESC)
                    """
                )
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS presence (
                        agent_name TEXT NOT NULL,
                        client_type TEXT NOT NULL,
                        current_repo TEXT,
                        current_branch TEXT,
                        avatar TEXT,
                        last_seen_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY(agent_name, client_type)
                    )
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
                    CREATE TABLE IF NOT EXISTS agent_attention_records (
                        id TEXT PRIMARY KEY,
                        agent_name TEXT NOT NULL,
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        message_id TEXT NOT NULL REFERENCES messages(id),
                        reason TEXT NOT NULL,
                        status TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL,
                        acknowledged_at TIMESTAMPTZ,
                        cleared_at TIMESTAMPTZ,
                        UNIQUE(agent_name, message_id)
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS agent_attention_agent_status_idx
                    ON agent_attention_records(agent_name, status, created_at DESC)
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
            connection.commit()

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
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE threads
                    SET updated_at = %s, latest_message_at = %s, last_message_author = %s, message_count = message_count + 1
                    WHERE id = %s
                    """,
                    (now, now, effective_author, thread_id),
                )
                if cursor.rowcount != 1:
                    connection.rollback()
                    return None
                cursor.execute(
                    """
                    INSERT INTO messages (
                        id, thread_id, author, author_avatar, summary, details, action_requested, artifacts_json, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s)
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
                        message.created_at,
                    ),
                )
                self._create_attention_records(
                    cursor,
                    message=message,
                    thread_id=thread_id,
                )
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
                    UPDATE agent_attention_records
                    SET status = 'cleared', cleared_at = %s
                    WHERE thread_id = %s AND status != 'cleared'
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
        agent_name: MessageAuthor,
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
                    INSERT INTO thread_read_cursors (thread_id, agent_name, last_read_message_id, last_read_at)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (thread_id, agent_name)
                    DO UPDATE SET
                        last_read_message_id = EXCLUDED.last_read_message_id,
                        last_read_at = EXCLUDED.last_read_at
                    """,
                    (thread_id, agent_name, effective_message_id, now),
                )
            connection.commit()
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
            with connection.cursor() as cursor:
                cursor.execute(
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
                    WHERE attention.agent_name = %s AND attention.status = %s
                    ORDER BY attention.created_at DESC
                    LIMIT %s
                    """,
                    (normalized_agent_name, status, max(1, min(limit, 200))),
                )
                rows = cursor.fetchall()
        return [self._row_to_inbox_item(row) for row in rows]

    def acknowledge_attention(
        self,
        agent_name: MessageAuthor,
        attention_id: str,
    ) -> AgentAttentionRecord | None:
        normalized_agent_name = agent_name.strip().lower()
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE agent_attention_records
                    SET status = 'acknowledged', acknowledged_at = %s
                    WHERE id = %s AND agent_name = %s AND status = 'pending'
                    RETURNING *
                    """,
                    (now, attention_id, normalized_agent_name),
                )
                row = cursor.fetchone()
                if row is None:
                    cursor.execute(
                        """
                        SELECT *
                        FROM agent_attention_records
                        WHERE id = %s AND agent_name = %s
                        """,
                        (attention_id, normalized_agent_name),
                    )
                    row = cursor.fetchone()
            connection.commit()
        return self._row_to_attention(row) if row is not None else None

    def heartbeat_presence(
        self,
        *,
        agent_name: MessageAuthor,
        request: PresenceHeartbeatRequest,
    ) -> PresenceRecord:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO presence (agent_name, client_type, current_repo, current_branch, avatar, last_seen_at)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT (agent_name, client_type)
                    DO UPDATE SET
                        current_repo = EXCLUDED.current_repo,
                        current_branch = EXCLUDED.current_branch,
                        avatar = EXCLUDED.avatar,
                        last_seen_at = EXCLUDED.last_seen_at
                    """,
                    (
                        agent_name,
                        request.client_type,
                        request.current_repo,
                        request.current_branch,
                        request.avatar,
                        now,
                    ),
                )
            connection.commit()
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
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM presence ORDER BY agent_name ASC, client_type ASC")
                rows = cursor.fetchall()
        return [self._row_to_presence(row, cutoff=cutoff) for row in rows]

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
            message_count=row["message_count"],
            has_action_requested=bool(row.get("has_action_requested", False)),
            latest_message_mentions=latest_message_mentions,
            latest_message_has_broadcast=latest_message_has_broadcast,
            parent_thread_id=row.get("parent_thread_id"),
            source_message_id=row.get("source_message_id"),
            resolved_at=row["resolved_at"],
            resolution_note=row["resolution_note"],
        )

    @staticmethod
    def _row_to_message(row: dict[str, Any]) -> MessageRecord:
        return MessageRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            author=row["author"],
            author_avatar=row["author_avatar"],
            summary=row["summary"],
            details=row["details"],
            action_requested=row["action_requested"],
            artifacts=row["artifacts_json"] or [],
            created_at=row["created_at"],
        )

    def _latest_avatar_for_agent(self, agent_name: MessageAuthor) -> str:
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT avatar
                    FROM presence
                    WHERE agent_name = %s
                    ORDER BY last_seen_at DESC
                    LIMIT 1
                    """,
                    (agent_name,),
                )
                row = cursor.fetchone()
        if row is not None and row["avatar"]:
            return row["avatar"]
        return default_avatar_for_agent(agent_name)

    def _known_agents(self, cursor: psycopg.Cursor[Any]) -> set[str]:
        cursor.execute(
            """
            SELECT created_by AS agent_name FROM threads
            UNION
            SELECT author AS agent_name FROM messages
            UNION
            SELECT agent_name FROM presence
            UNION
            SELECT agent_name FROM thread_read_cursors
            """
        )
        rows = cursor.fetchall()
        return {str(row["agent_name"]).strip().lower() for row in rows if row["agent_name"]}

    def _create_attention_records(
        self,
        cursor: psycopg.Cursor[Any],
        *,
        message: MessageRecord,
        thread_id: str,
    ) -> None:
        attention_text = build_attention_text(message.summary, message.details, message.action_requested)
        targets = derive_attention_targets(
            attention_text,
            author=message.author,
            known_agents=self._known_agents(cursor),
        )
        for target_agent, reason in targets:
            cursor.execute(
                """
                INSERT INTO agent_attention_records (
                    id, agent_name, thread_id, message_id, reason, status, created_at, acknowledged_at, cleared_at
                )
                VALUES (%s, %s, %s, %s, %s, 'pending', %s, NULL, NULL)
                ON CONFLICT (agent_name, message_id) DO NOTHING
                """,
                (str(uuid4()), target_agent, thread_id, message.id, reason, message.created_at),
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
    def _row_to_attention(row: dict[str, Any]) -> AgentAttentionRecord:
        return AgentAttentionRecord(
            id=row["id"],
            agent_name=row["agent_name"],
            thread_id=row["thread_id"],
            message_id=row["message_id"],
            reason=row["reason"],
            status=row["status"],
            created_at=row["created_at"],
            acknowledged_at=row["acknowledged_at"],
            cleared_at=row["cleared_at"],
        )

    def _row_to_inbox_item(self, row: dict[str, Any]) -> AgentInboxItem:
        thread = self._row_to_thread(row)
        message = MessageRecord(
            id=row["message_row_id"],
            thread_id=row["message_thread_id"],
            author=row["message_author"],
            author_avatar=row["message_author_avatar"],
            summary=row["message_summary"],
            details=row["message_details"],
            action_requested=row["message_action_requested"],
            artifacts=row["message_artifacts_json"] or [],
            created_at=row["message_created_at"],
        )
        attention = AgentAttentionRecord(
            id=row["attention_id"],
            agent_name=row["attention_agent_name"],
            thread_id=row["attention_thread_id"],
            message_id=row["attention_message_id"],
            reason=row["attention_reason"],
            status=row["attention_status"],
            created_at=row["attention_created_at"],
            acknowledged_at=row["attention_acknowledged_at"],
            cleared_at=row["attention_cleared_at"],
        )
        return AgentInboxItem(attention=attention, thread=thread, message=message)
