import atexit
from contextlib import asynccontextmanager
import sys
import threading
from typing import Literal

import anyio
from mcp.server.fastmcp import FastMCP
import mcp.types as types
from mcp.shared.message import SessionMessage

from agent_collab.config import (
    APP_NAME,
    MCP_AGENT_NAME,
    MCP_AVATAR,
    MCP_CURRENT_BRANCH,
    MCP_CURRENT_REPO,
    DELIVERY_CLAIM_TTL_SECONDS,
    MCP_HEARTBEAT_SECONDS,
    PRESENCE_TTL_SECONDS,
)
from agent_collab.host_contracts import host_supports_required_capabilities, select_notification_hosts
from agent_collab.constants import (
    DELIVERY_STATUS_ACKNOWLEDGED,
    DELIVERY_STATUS_CLAIMED,
    DELIVERY_STATUS_PENDING,
    HOST_STATUS_ONLINE,
    PRESENCE_CLIENT_TYPE_MCP,
    THREAD_STATUS_OPEN,
    THREAD_STATUS_RESOLVED,
)
from agent_collab.main import build_store
from agent_collab.models import (
    HostHeartbeatRequest,
    MessageCreateRequest,
    NotifyAgentRequest,
    PresenceHeartbeatRequest,
    ResolveThreadRequest,
    ThreadCreateRequest,
)

store = build_store()
mcp = FastMCP(f"{APP_NAME}-mcp")
_stop_heartbeat = threading.Event()


def _normalize_author(author: str) -> str:
    normalized = author.strip().lower()
    if not normalized:
        raise ValueError("author must be a non-empty string")
    return normalized


def _heartbeat_loop() -> None:
    while not _stop_heartbeat.is_set():
        store.heartbeat_presence(
            agent_name=_normalize_author(MCP_AGENT_NAME),
            request=PresenceHeartbeatRequest(
                client_type=PRESENCE_CLIENT_TYPE_MCP,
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


@asynccontextmanager
async def _framed_stdio_server():
    """Use standard MCP Content-Length framing instead of line-delimited JSON."""
    stdin = anyio.wrap_file(sys.stdin.buffer)
    stdout = anyio.wrap_file(sys.stdout.buffer)

    read_stream_writer, read_stream = anyio.create_memory_object_stream(16)
    write_stream, write_stream_reader = anyio.create_memory_object_stream(16)

    async def stdin_reader() -> None:
        try:
            async with read_stream_writer:
                while True:
                    headers: dict[str, str] = {}
                    while True:
                        line = await stdin.readline()
                        if line == b"":
                            return
                        if line in (b"\r\n", b"\n"):
                            break

                        key, sep, value = line.decode("utf-8").partition(":")
                        if not sep:
                            await read_stream_writer.send(ValueError(f"invalid MCP header line: {line!r}"))
                            headers = {}
                            break
                        headers[key.strip().lower()] = value.strip()

                    content_length = headers.get("content-length")
                    if not content_length:
                        continue

                    body = await stdin.read(int(content_length))
                    try:
                        message = types.JSONRPCMessage.model_validate_json(body.decode("utf-8"))
                    except Exception as exc:
                        await read_stream_writer.send(exc)
                        continue

                    await read_stream_writer.send(SessionMessage(message))
        except anyio.ClosedResourceError:
            await anyio.lowlevel.checkpoint()

    async def stdout_writer() -> None:
        try:
            async with write_stream_reader:
                async for session_message in write_stream_reader:
                    payload = session_message.message.model_dump_json(
                        by_alias=True,
                        exclude_none=True,
                    ).encode("utf-8")
                    await stdout.write(f"Content-Length: {len(payload)}\r\n\r\n".encode("ascii"))
                    await stdout.write(payload)
                    await stdout.flush()
        except anyio.ClosedResourceError:
            await anyio.lowlevel.checkpoint()

    async with anyio.create_task_group() as task_group:
        task_group.start_soon(stdin_reader)
        task_group.start_soon(stdout_writer)
        yield read_stream, write_stream


async def _run_mcp_server() -> None:
    async with _framed_stdio_server() as (read_stream, write_stream):
        await mcp._mcp_server.run(
            read_stream,
            write_stream,
            mcp._mcp_server.create_initialization_options(),
        )


@mcp.tool()
def list_threads(
    status: Literal[THREAD_STATUS_OPEN, THREAD_STATUS_RESOLVED] | None = None,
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
    author: str = MCP_AGENT_NAME,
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
    author: str = MCP_AGENT_NAME,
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
    threads = store.list_threads(status=THREAD_STATUS_OPEN, repo=repo, branch=branch, limit=200)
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
            client_type=PRESENCE_CLIENT_TYPE_MCP,
            current_repo=repo if repo is not None else MCP_CURRENT_REPO,
            current_branch=branch if branch is not None else MCP_CURRENT_BRANCH,
            avatar=avatar if avatar is not None else MCP_AVATAR,
        ),
    )
    return presence.model_dump(mode="json")


@mcp.tool()
def list_my_inbox() -> dict:
    """List pending inbox items for the current MCP agent."""
    inbox = store.list_agent_attention(agent_name=_normalize_author(MCP_AGENT_NAME))
    return {"agent_name": MCP_AGENT_NAME, "inbox": [item.model_dump(mode="json") for item in inbox]}


@mcp.tool()
def acknowledge_inbox_item(attention_id: str) -> dict:
    """Acknowledge one inbox item for the current MCP agent."""
    item = store.acknowledge_agent_attention(attention_id, agent_name=_normalize_author(MCP_AGENT_NAME))
    if item is None:
        raise ValueError(f"inbox item not found: {attention_id}")
    return item.model_dump(mode="json")


@mcp.tool()
def hydrate_turn(limit: int = 5) -> dict:
    """Return a compact turn-start attention packet for the current MCP agent."""
    packet = store.hydrate_turn(agent_name=_normalize_author(MCP_AGENT_NAME), limit=limit)
    return packet.model_dump(mode="json")


@mcp.tool()
def list_hosts(agent_name: str | None = None) -> dict:
    """List active registered hosts, optionally scoped to one agent."""
    hosts = store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_name=_normalize_author(agent_name) if agent_name else None)
    return {"hosts": [host.model_dump(mode="json") for host in hosts]}


@mcp.tool()
def heartbeat_host(
    host_id: str,
    host_type: str,
    capabilities: list[str] | None = None,
    metadata: dict | None = None,
    priority: int = 100,
    display_name: str | None = None,
    author: str = MCP_AGENT_NAME,
) -> dict:
    """Register or refresh a reachable host for the current agent."""
    host = store.heartbeat_host_registration(
        agent_name=_normalize_author(author),
        request=HostHeartbeatRequest(
            host_id=host_id,
            host_type=host_type,
            display_name=display_name,
            capabilities=capabilities or [],
            metadata=metadata or {},
            priority=priority,
        ),
    )
    return host.model_dump(mode="json")


@mcp.tool()
def plan_notify_agent(
    agent_name: str,
    reason: str,
    summary: str,
    details: str | None = None,
    action_requested: str | None = None,
    thread_id: str | None = None,
    message_id: str | None = None,
    thread_url: str | None = None,
    required_capabilities: list[str] | None = None,
    fanout: Literal["best", "all"] = "best",
) -> dict:
    """Compute which currently-online hosts match a notify-agent request without delivering it."""
    plan = NotifyAgentRequest(
        reason=reason,
        summary=summary,
        details=details,
        action_requested=action_requested,
        thread_id=thread_id,
        message_id=message_id,
        thread_url=thread_url,
        required_capabilities=required_capabilities or [],
        fanout=fanout,
    )
    hosts = [
        host
        for host in store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_name=_normalize_author(agent_name))
        if host.status == HOST_STATUS_ONLINE
        and host_supports_required_capabilities(host, plan.required_capabilities)
    ]
    selected_hosts = select_notification_hosts(
        hosts,
        required_capabilities=plan.required_capabilities,
        fanout=plan.fanout,
        preferred_thread_id=plan.thread_id,
    )
    return {
        "agent_name": agent_name,
        "reason": plan.reason,
        "summary": plan.summary,
        "details": plan.details,
        "action_requested": plan.action_requested,
        "thread_id": plan.thread_id,
        "message_id": plan.message_id,
        "thread_url": plan.thread_url,
        "required_capabilities": plan.required_capabilities,
        "fanout": plan.fanout,
        "matched_host_count": len(hosts),
        "selected_hosts": [host.model_dump(mode="json") for host in selected_hosts],
    }


@mcp.tool()
def notify_agent(
    agent_name: str,
    reason: str,
    summary: str,
    details: str | None = None,
    action_requested: str | None = None,
    thread_id: str | None = None,
    message_id: str | None = None,
    thread_url: str | None = None,
    required_capabilities: list[str] | None = None,
    fanout: Literal["best", "all"] = "best",
) -> dict:
    """Persist a notify-agent request into the delivery queue for matching online hosts."""
    request = NotifyAgentRequest(
        reason=reason,
        summary=summary,
        details=details,
        action_requested=action_requested,
        thread_id=thread_id,
        message_id=message_id,
        thread_url=thread_url,
        required_capabilities=required_capabilities or [],
        fanout=fanout,
    )
    plan, deliveries = store.enqueue_agent_notification(
        agent_name=_normalize_author(agent_name),
        request=request,
        ttl_seconds=PRESENCE_TTL_SECONDS,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    return {
        **plan.model_dump(mode="json"),
        "deliveries": [delivery.model_dump(mode="json") for delivery in deliveries],
    }


@mcp.tool()
def list_agent_deliveries(
    agent_name: str = MCP_AGENT_NAME,
    status: Literal[DELIVERY_STATUS_PENDING, DELIVERY_STATUS_CLAIMED, DELIVERY_STATUS_ACKNOWLEDGED] | None = None,
    host_id: str | None = None,
) -> dict:
    """List queued deliveries for an agent, optionally filtered by status or host."""
    deliveries = store.list_agent_deliveries(
        agent_name=_normalize_author(agent_name),
        status=status,
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    return {"deliveries": [delivery.model_dump(mode="json") for delivery in deliveries]}


@mcp.tool()
def claim_delivery(host_id: str, agent_name: str = MCP_AGENT_NAME) -> dict:
    """Claim the next pending delivery for a specific host."""
    delivery = store.claim_agent_delivery(
        agent_name=_normalize_author(agent_name),
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    if delivery is None:
        raise ValueError(f"no pending delivery found for host: {host_id}")
    return delivery.model_dump(mode="json")


@mcp.tool()
def acknowledge_delivery(delivery_id: str, host_id: str | None = None, agent_name: str = MCP_AGENT_NAME) -> dict:
    """Acknowledge one queued delivery for the current agent."""
    delivery = store.acknowledge_agent_delivery(
        delivery_id,
        agent_name=_normalize_author(agent_name),
        host_id=host_id,
    )
    if delivery is None:
        raise ValueError(f"delivery not found: {delivery_id}")
    return delivery.model_dump(mode="json")


if __name__ == "__main__":
    _start_heartbeat()
    atexit.register(_stop_heartbeat_loop)
    anyio.run(_run_mcp_server)
