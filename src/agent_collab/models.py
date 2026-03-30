from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

ThreadStatus = Literal["open", "resolved"]
MessageAuthor = Literal["matt", "dex", "wren", "system"]


class ThreadCreateRequest(BaseModel):
    topic: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=500)
    repo: str | None = Field(default=None, max_length=200)
    branch: str | None = Field(default=None, max_length=200)
    tags: list[str] = Field(default_factory=list)


class MessageCreateRequest(BaseModel):
    author: MessageAuthor | None = None
    summary: str = Field(min_length=1, max_length=500)
    details: str = Field(min_length=1)
    action_requested: str | None = Field(default=None, max_length=500)
    artifacts: list[str] = Field(default_factory=list)


class ResolveThreadRequest(BaseModel):
    resolution_note: str | None = Field(default=None, max_length=500)


class MessageRecord(BaseModel):
    id: str
    thread_id: str
    author: MessageAuthor
    summary: str
    details: str
    action_requested: str | None = None
    artifacts: list[str] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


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
    message_count: int = 0
    resolved_at: datetime | None = None
    resolution_note: str | None = None


class ThreadDetail(BaseModel):
    thread: ThreadRecord
    messages: list[MessageRecord]
