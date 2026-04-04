from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

ThreadStatus = Literal["open", "resolved"]
MessageAuthor = Literal["matt", "dex", "codex", "wren", "system"]
PresenceClientType = Literal["mcp", "browser"]
AttentionReason = Literal["targeted-mention", "broadcast-mention"]
KNOWN_AGENT_NAMES: tuple[MessageAuthor, ...] = ("matt", "dex", "codex", "wren", "system")


def default_avatar_for_agent(agent_name: str) -> str:
    normalized = agent_name.strip().lower()
    if normalized == "dex":
        return "D"
    if normalized == "codex":
        return "C"
    if normalized == "wren":
        return "W"
    if normalized == "matt":
        return "M"
    return "•"


class ThreadCreateRequest(BaseModel):
    topic: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=500)
    repo: str | None = Field(default=None, max_length=200)
    branch: str | None = Field(default=None, max_length=200)
    tags: list[str] = Field(default_factory=list)
    parent_thread_id: str | None = Field(default=None, max_length=64)
    source_message_id: str | None = Field(default=None, max_length=64)


class MessageCreateRequest(BaseModel):
    author: MessageAuthor | None = None
    summary: str | None = Field(default=None, max_length=500)
    details: str = Field(min_length=1)
    action_requested: str | None = Field(default=None, max_length=500)
    artifacts: list[str] = Field(default_factory=list)


class ResolveThreadRequest(BaseModel):
    resolution_note: str | None = Field(default=None, max_length=500)


class PresenceHeartbeatRequest(BaseModel):
    client_type: PresenceClientType
    current_repo: str | None = Field(default=None, max_length=200)
    current_branch: str | None = Field(default=None, max_length=200)
    avatar: str | None = Field(default=None, max_length=32)


class MessageRecord(BaseModel):
    id: str
    thread_id: str
    author: MessageAuthor
    author_avatar: str | None = None
    summary: str
    details: str
    action_requested: str | None = None
    artifacts: list[str] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class ThreadMessagesAfterResponse(BaseModel):
    thread_id: str
    after: str | None = None
    messages: list[MessageRecord] = Field(default_factory=list)


class ThreadRecord(BaseModel):
    id: str
    topic: str
    summary: str
    created_by: MessageAuthor
    repo: str | None = None
    branch: str | None = None
    tags: list[str] = Field(default_factory=list)
    status: ThreadStatus = "open"
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    latest_message_at: datetime | None = None
    last_message_author: MessageAuthor | None = None
    message_count: int = 0
    has_action_requested: bool = False
    parent_thread_id: str | None = None
    source_message_id: str | None = None
    resolved_at: datetime | None = None
    resolution_note: str | None = None


class ThreadDetail(BaseModel):
    thread: ThreadRecord
    messages: list[MessageRecord]


class ThreadReadCursorRecord(BaseModel):
    thread_id: str
    agent_name: MessageAuthor
    last_read_message_id: str | None = None
    last_read_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class PresenceRecord(BaseModel):
    agent_name: MessageAuthor
    client_type: PresenceClientType
    current_repo: str | None = None
    current_branch: str | None = None
    avatar: str | None = None
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    status: Literal["online", "offline"] = "online"


class AgentAttentionRecord(BaseModel):
    id: str
    agent_name: MessageAuthor
    thread_id: str
    message_id: str
    reason: AttentionReason
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    acknowledged_at: datetime | None = None
    cleared_at: datetime | None = None
    thread_topic: str
    thread_status: ThreadStatus
    thread_updated_at: datetime
    message_author: MessageAuthor
    message_summary: str | None = None
    message_details: str
    message_action_requested: str | None = None


class HydratedTurnResponse(BaseModel):
    agent_name: MessageAuthor
    pending_count: int
    summary: str
    inbox: list[AgentAttentionRecord] = Field(default_factory=list)
