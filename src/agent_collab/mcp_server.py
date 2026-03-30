import atexit
import threading
from time import sleep
from typing import Literal

from mcp.server.fastmcp import FastMCP

from agent_collab.config import (
    APP_NAME,
    MCP_AGENT_NAME,
    MCP_AVATAR,
    MCP_CURRENT_BRANCH,
    MCP_CURRENT_REPO,
    MCP_HEARTBEAT_SECONDS,
)
from agent_collab.main import build_store
from agent_collab.models import (
    MessageCreateRequest,
    MessageAuthor,
    PresenceHeartbeatRequest,
    ResolveThreadRequest,
    ThreadCreateRequest,
)

store = build_store()
mcp = FastMCP(f"{APP_NAME}-mcp")
_stop_heartbeat = threading.Event()


def _normalize_author(author: str) -> MessageAuthor:
    normalized = author.strip().lower()
    if normalized not in {"matt", "dex", "wren", "system"}:
        raise ValueError("author must be one of: matt, dex, wren, system")
    return normalized  # type: ignore[return-value]


def _heartbeat_loop() -> None:
    while not _stop_heartbeat.is_set():
        store.heartbeat_presence(
            agent_name=_normalize_author(MCP_AGENT_NAME),
            request=PresenceHeartbeatRequest(
                client_type="mcp",
                current_repo=MCP_CURRENT_REPO,
                current_branch=MCP_CURRENT_BRANCH,
                avatar=MCP_AVATAR,
            ),
        )
        _stop_heartbeat.wait(MCP_HEARTBEAT_SECONDS)


def _start_heartbeat() -> None:
    threading.Thread(target=_heartbeat_loop, name="agent-collab-heartbeat", daemon=True).start()


def _stop_heartbeat_loop() -> None:
    _stop_heartbeat.set()


@mcp.tool()
def list_threads(
    status: Literal["open", "resolved"] | None = None,
    repo: str | None = None,
    branch: str | None = None,
    topic: str | None = None,
    limit: int = 100,
) -> list[dict]:
    """List collaboration threads, optionally filtered by status, repo, branch, or topic."""
    threads = store.list_threads(status=status, repo=repo, branch=branch, topic=topic, limit=limit)
    return [thread.model_dump(mode="json") for thread in threads]


@mcp.tool()
def get_thread(thread_id: str) -> dict:
    """Fetch one thread with its full message history."""
    detail = store.get_thread_detail(thread_id)
    if detail is None:
        raise ValueError(f"thread not found: {thread_id}")
    return detail.model_dump(mode="json")


@mcp.tool()
def create_thread(
    topic: str,
    summary: str,
    author: str = "dex",
    repo: str | None = None,
    branch: str | None = None,
    tags: list[str] | None = None,
) -> dict:
    """Create a new collaboration thread."""
    thread = store.create_thread(
        ThreadCreateRequest(
            topic=topic,
            summary=summary,
            repo=repo,
            branch=branch,
            tags=tags or [],
        ),
        created_by=_normalize_author(author),
    )
    return thread.model_dump(mode="json")


@mcp.tool()
def add_message(
    thread_id: str,
    summary: str,
    details: str,
    author: str = "dex",
    action_requested: str | None = None,
    artifacts: list[str] | None = None,
) -> dict:
    """Append a structured message to an existing thread."""
    message = store.add_message(
        thread_id,
        MessageCreateRequest(
            summary=summary,
            details=details,
            action_requested=action_requested,
            artifacts=artifacts or [],
        ),
        author=_normalize_author(author),
    )
    if message is None:
        raise ValueError(f"thread not found: {thread_id}")
    return message.model_dump(mode="json")


@mcp.tool()
def resolve_thread(thread_id: str, resolution_note: str | None = None) -> dict:
    """Resolve a thread once the decision or handoff is complete."""
    thread = store.resolve_thread(thread_id, ResolveThreadRequest(resolution_note=resolution_note))
    if thread is None:
        raise ValueError(f"thread not found: {thread_id}")
    return thread.model_dump(mode="json")


@mcp.tool()
def find_open_threads_for_branch(repo: str, branch: str) -> list[dict]:
    """List open threads for a specific repo and branch."""
    threads = store.list_threads(status="open", repo=repo, branch=branch, limit=200)
    return [thread.model_dump(mode="json") for thread in threads]


@mcp.tool()
def heartbeat_presence(
    author: str = MCP_AGENT_NAME,
    repo: str | None = None,
    branch: str | None = None,
    avatar: str | None = None,
) -> dict:
    """Update agent presence manually for the current MCP session."""
    presence = store.heartbeat_presence(
        agent_name=_normalize_author(author),
        request=PresenceHeartbeatRequest(
            client_type="mcp",
            current_repo=repo if repo is not None else MCP_CURRENT_REPO,
            current_branch=branch if branch is not None else MCP_CURRENT_BRANCH,
            avatar=avatar if avatar is not None else MCP_AVATAR,
        ),
    )
    return presence.model_dump(mode="json")


if __name__ == "__main__":
    _start_heartbeat()
    atexit.register(_stop_heartbeat_loop)
    mcp.run()
