import json
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from agent_collab.models import (
    AgentAttentionRecord,
    HydratedTurnResponse,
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
from agent_collab.mentions import extract_explicit_mentions, resolve_attention_targets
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
                    CREATE TABLE IF NOT EXISTS agent_attention (
                        id TEXT PRIMARY KEY,
                        agent_name TEXT NOT NULL,
                        thread_id TEXT NOT NULL REFERENCES threads(id),
                        message_id TEXT NOT NULL REFERENCES messages(id),
                        reason TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL,
                        acknowledged_at TIMESTAMPTZ,
                        cleared_at TIMESTAMPTZ
                    )
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS agent_attention_agent_pending_idx
                    ON agent_attention(agent_name, created_at DESC)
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
                self._create_attention_records(cursor, message=message)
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

    def list_agent_attention(self, *, agent_name: MessageAuthor) -> list[AgentAttentionRecord]:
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
                        messages.action_requested AS message_action_requested
                    FROM agent_attention
                    JOIN threads ON threads.id = agent_attention.thread_id
                    JOIN messages ON messages.id = agent_attention.message_id
                    WHERE agent_attention.agent_name = %s
                      AND agent_attention.cleared_at IS NULL
                      AND agent_attention.acknowledged_at IS NULL
                    ORDER BY agent_attention.created_at DESC
                    """,
                    (agent_name,),
                )
                rows = cursor.fetchall()
        return [self._row_to_attention(row) for row in rows]

    def acknowledge_agent_attention(self, attention_id: str, *, agent_name: MessageAuthor) -> AgentAttentionRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE agent_attention
                    SET acknowledged_at = %s
                    WHERE id = %s
                      AND agent_name = %s
                      AND cleared_at IS NULL
                    """,
                    (now, attention_id, agent_name),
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
                        messages.action_requested AS message_action_requested
                    FROM agent_attention
                    JOIN threads ON threads.id = agent_attention.thread_id
                    JOIN messages ON messages.id = agent_attention.message_id
                    WHERE agent_attention.id = %s
                      AND agent_attention.agent_name = %s
                    """,
                    (attention_id, agent_name),
                )
                row = cursor.fetchone()
            connection.commit()
        return self._row_to_attention(row) if row is not None else None

    def hydrate_turn(self, *, agent_name: MessageAuthor, limit: int = 5) -> HydratedTurnResponse:
        inbox = self.list_agent_attention(agent_name=agent_name)[: max(1, limit)]
        pending_count = len(inbox)
        if pending_count == 0:
            summary = f"No pending agent-collab attention for @{agent_name}."
        else:
            lead = inbox[0]
            summary = (
                f"You have {pending_count} pending agent-collab attention item"
                f"{'' if pending_count == 1 else 's'} for @{agent_name}. "
                f"Most recent: {lead.reason} in '{lead.thread_topic}' from {lead.message_author}."
            )
        return HydratedTurnResponse(
            agent_name=agent_name,
            pending_count=pending_count,
            summary=summary,
            inbox=inbox,
        )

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

    @staticmethod
    def _row_to_attention(row: dict[str, Any]) -> AgentAttentionRecord:
        return AgentAttentionRecord(
            id=row["id"],
            agent_name=row["agent_name"],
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

    def _create_attention_records(self, cursor: psycopg.Cursor[Any], *, message: MessageRecord) -> None:
        mentions = extract_explicit_mentions(message.summary, message.details, message.action_requested)
        targets = resolve_attention_targets(author=message.author, mentions=mentions)
        for agent_name, reason in targets.items():
            cursor.execute(
                """
                INSERT INTO agent_attention (
                    id, agent_name, thread_id, message_id, reason, created_at, acknowledged_at, cleared_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (str(uuid4()), agent_name, message.thread_id, message.id, reason, message.created_at, None, None),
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
