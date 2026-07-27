from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from agent_collab.bridge_runtime import list_bridge_events, list_bridge_statuses, load_bridge_config, save_bridge_config
from agent_collab.config import (
    APP_NAME,
    AUTH_TOKEN,
    DATABASE_URL,
    DB_PATH,
    DEFAULT_AGENT_NAME,
    DELIVERY_CLAIM_TTL_SECONDS,
    PRESENCE_TTL_SECONDS,
)
from agent_collab.host_contracts import (
    get_host_contract,
    host_supports_required_capabilities,
    list_host_contracts,
    select_notification_hosts,
)
from agent_collab.constants import HOST_STATUS_ONLINE
from agent_collab.models import (
    AgentAttentionRecord,
    AgentDeliveryRecord,
    BridgeEventRecord,
    BridgeRuntimeConfigRecord,
    BridgeStatusRecord,
    DecideThreadRequest,
    HostContractRecord,
    HostHeartbeatRequest,
    HostRegistrationRecord,
    HydratedTurnResponse,
    MessageCreateRequest,
    MessageAuthor,
    MessageRecord,
    NotifyAgentPlan,
    NotifyAgentResult,
    NotifyAgentRequest,
    PresenceHeartbeatRequest,
    PresenceRecord,
    ResolveThreadRequest,
    ThreadCreateRequest,
    ThreadDetail,
    ThreadLineage,
    ThreadMessagesAfterResponse,
    ThreadReadCursorRecord,
    ThreadRecord,
)
from agent_collab.mentions import extract_explicit_mentions, resolve_attention_targets
from agent_collab.postgres_store import PostgresCollaborationStore
from agent_collab.security import require_agent_identity
from agent_collab.store import (
    CollaborationStore,
    CollaborationStoreProtocol,
    InvalidThreadReferenceError,
    ThreadAlreadyDecidedError,
)

app = FastAPI(title=APP_NAME, version="0.1.0")
FRONTEND_DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
FRONTEND_ASSETS_DIR = FRONTEND_DIST_DIR / "assets"
BRIDGE_DATA_DIR = DB_PATH.parent
if FRONTEND_ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="frontend-assets")


def build_store() -> CollaborationStoreProtocol:
    if DATABASE_URL:
        return PostgresCollaborationStore(DATABASE_URL)
    return CollaborationStore(DB_PATH)


store = build_store()
connections: set[WebSocket] = set()


async def broadcast_thread_change() -> None:
    await _broadcast({"type": "thread.changed"})


async def broadcast_presence_change() -> None:
    await _broadcast({"type": "presence.changed"})


async def broadcast_message_created(thread: ThreadRecord, message: MessageRecord) -> None:
    await _broadcast(
        {
            "type": "message.created",
            "thread": {
                "id": thread.id,
                "status": thread.status,
                "latest_message_at": thread.latest_message_at.isoformat() if thread.latest_message_at else None,
                "last_message_author": thread.last_message_author,
                "message_count": thread.message_count,
                "has_action_requested": thread.has_action_requested,
            },
            "message": message.model_dump(mode="json"),
        }
    )
    await broadcast_thread_change()


async def broadcast_thread_resolved(thread: ThreadRecord) -> None:
    await _broadcast(
        {
            "type": "thread.resolved",
            "thread": {
                "id": thread.id,
                "status": thread.status,
                "resolved_at": thread.resolved_at.isoformat() if thread.resolved_at else None,
                "resolution_note": thread.resolution_note,
                "latest_message_at": thread.latest_message_at.isoformat() if thread.latest_message_at else None,
                "last_message_author": thread.last_message_author,
                "message_count": thread.message_count,
                "has_action_requested": thread.has_action_requested,
            },
        }
    )
    await broadcast_thread_change()


async def broadcast_presence_updated(presence: PresenceRecord) -> None:
    await _broadcast({"type": "presence.updated", "presence": presence.model_dump(mode="json")})
    await broadcast_presence_change()


async def broadcast_host_change() -> None:
    await _broadcast({"type": "host.changed"})


async def broadcast_delivery_change() -> None:
    await _broadcast({"type": "delivery.changed"})


def _require_matching_agent(path_agent_name: str, current_agent_name: MessageAuthor) -> MessageAuthor:
    if path_agent_name != current_agent_name:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    return current_agent_name


async def _broadcast(payload: dict[str, Any]) -> None:
    # Broadcasting is a best-effort side channel: a subscriber that already
    # went away must not fail the request that triggered the broadcast, and
    # must be dropped so it doesn't fail every broadcast after it too.
    stale_connections: list[WebSocket] = []
    for connection in connections:
        try:
            await connection.send_json(payload)
        except (RuntimeError, WebSocketDisconnect):
            stale_connections.append(connection)
    for connection in stale_connections:
        connections.discard(connection)


_BUILD_STUB_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>agent-collab</title>
  </head>
  <body>
    <main>
      <h1>agent-collab</h1>
      <p>The API is running. The web UI has not been built.</p>
      <p>Run <code>npm run build</code> in <code>frontend/</code>. The Docker image builds it automatically.</p>
    </main>
  </body>
</html>
"""


@app.get("/", response_class=HTMLResponse, response_model=None)
def home():
    index_file = FRONTEND_DIST_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    return HTMLResponse(_BUILD_STUB_HTML)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/session/config")
def session_config() -> dict[str, str | bool]:
    return {
        "default_agent_name": DEFAULT_AGENT_NAME,
        "auth_token_required": AUTH_TOKEN is not None,
        "app_name": APP_NAME,
    }


@app.get("/bridge/status", response_model=list[BridgeStatusRecord])
def bridge_status() -> list[BridgeStatusRecord]:
    return list_bridge_statuses(BRIDGE_DATA_DIR)


@app.get("/bridge/events", response_model=list[BridgeEventRecord])
def bridge_events(
    agent_name: str | None = Query(default=None),
    limit: int = Query(default=40, ge=1, le=200),
) -> list[BridgeEventRecord]:
    return list_bridge_events(BRIDGE_DATA_DIR, agent_name=agent_name, limit=limit)


@app.get("/bridge/config", response_model=BridgeRuntimeConfigRecord)
def bridge_config(agent_name: str = Query(default=DEFAULT_AGENT_NAME)) -> BridgeRuntimeConfigRecord:
    return load_bridge_config(BRIDGE_DATA_DIR, agent_name)


@app.put("/bridge/config", response_model=BridgeRuntimeConfigRecord)
def update_bridge_config(
    request: BridgeRuntimeConfigRecord,
    _: Annotated[str, Depends(require_agent_identity)],
) -> BridgeRuntimeConfigRecord:
    return save_bridge_config(BRIDGE_DATA_DIR, request)


@app.get("/presence", response_model=list[PresenceRecord])
def list_presence() -> list[PresenceRecord]:
    return store.list_presence(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.get("/hosts", response_model=list[HostRegistrationRecord])
def list_hosts() -> list[HostRegistrationRecord]:
    return store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.get("/host-contracts", response_model=list[HostContractRecord])
def get_host_contracts() -> list[HostContractRecord]:
    return list_host_contracts()


@app.get("/host-contracts/{host_type}", response_model=HostContractRecord)
def get_host_contract_detail(host_type: str) -> HostContractRecord:
    contract = get_host_contract(host_type)
    if contract is None:
        raise HTTPException(status_code=404, detail="Host contract not found.")
    return contract


@app.get("/agents/{agent_name}/hosts", response_model=list[HostRegistrationRecord])
def list_agent_hosts(agent_name: str) -> list[HostRegistrationRecord]:
    return store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_name=agent_name)


@app.post("/presence/heartbeat", response_model=PresenceRecord)
async def heartbeat_presence(
    request: PresenceHeartbeatRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> PresenceRecord:
    presence = store.heartbeat_presence(agent_name=agent_name, request=request)
    await broadcast_presence_updated(presence)
    return presence


@app.post("/agents/{agent_name}/hosts/heartbeat", response_model=HostRegistrationRecord)
async def heartbeat_host_registration(
    agent_name: str,
    request: HostHeartbeatRequest,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> HostRegistrationRecord:
    if agent_name != current_agent_name:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    host = store.heartbeat_host_registration(agent_name=agent_name, request=request)
    await broadcast_host_change()
    return host


@app.post("/agents/{agent_name}/notify/plan", response_model=NotifyAgentPlan)
def plan_agent_notification(
    agent_name: str,
    request: NotifyAgentRequest,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> NotifyAgentPlan:
    hosts = [
        host
        for host in store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_name=agent_name)
        if host.status == HOST_STATUS_ONLINE
        and host_supports_required_capabilities(host, request.required_capabilities)
    ]
    selected_hosts = select_notification_hosts(
        hosts,
        required_capabilities=request.required_capabilities,
        fanout=request.fanout,
        preferred_thread_id=request.thread_id,
    )
    return NotifyAgentPlan(
        agent_name=agent_name,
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
    )


@app.post("/agents/{agent_name}/notify", response_model=NotifyAgentResult)
async def notify_agent(
    agent_name: str,
    request: NotifyAgentRequest,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> NotifyAgentResult:
    plan, deliveries = store.enqueue_agent_notification(
        agent_name=agent_name,
        request=request,
        ttl_seconds=PRESENCE_TTL_SECONDS,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    if deliveries:
        await broadcast_delivery_change()
    return NotifyAgentResult(**plan.model_dump(), deliveries=deliveries)


@app.get("/agents/{agent_name}/deliveries", response_model=list[AgentDeliveryRecord])
def list_agent_deliveries(
    agent_name: str,
    status: str | None = Query(default=None, pattern="^(pending|claimed|acknowledged)$"),
    host_id: str | None = Query(default=None),
) -> list[AgentDeliveryRecord]:
    return store.list_agent_deliveries(
        agent_name=agent_name,
        status=status,
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )


@app.post("/agents/{agent_name}/deliveries/claim", response_model=AgentDeliveryRecord)
async def claim_agent_delivery(
    agent_name: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
    host_id: str = Query(..., min_length=1),
) -> AgentDeliveryRecord:
    if agent_name != current_agent_name:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.claim_agent_delivery(
        agent_name=agent_name,
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    if delivery is None:
        raise HTTPException(status_code=404, detail="No pending delivery found.")
    await broadcast_delivery_change()
    return delivery


@app.post("/agents/{agent_name}/deliveries/{delivery_id}/ack", response_model=AgentDeliveryRecord)
async def acknowledge_agent_delivery(
    agent_name: str,
    delivery_id: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
    host_id: str | None = Query(default=None),
) -> AgentDeliveryRecord:
    if agent_name != current_agent_name:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.acknowledge_agent_delivery(delivery_id, agent_name=agent_name, host_id=host_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    await broadcast_delivery_change()
    return delivery


@app.post("/agents/{agent_name}/deliveries/{delivery_id}/release", response_model=AgentDeliveryRecord)
async def release_agent_delivery(
    agent_name: str,
    delivery_id: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
    host_id: str | None = Query(default=None),
) -> AgentDeliveryRecord:
    if agent_name != current_agent_name:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.release_agent_delivery(delivery_id, agent_name=agent_name, host_id=host_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Claimed delivery not found.")
    await broadcast_delivery_change()
    return delivery


@app.get("/agents/{agent_name}/inbox", response_model=list[AgentAttentionRecord])
def list_agent_inbox(
    agent_name: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> list[AgentAttentionRecord]:
    resolved_agent_name = _require_matching_agent(agent_name, current_agent_name)
    return store.list_agent_attention(agent_name=resolved_agent_name)


@app.post("/agents/{agent_name}/inbox/{attention_id}/ack", response_model=AgentAttentionRecord)
def acknowledge_agent_inbox_item(
    agent_name: str,
    attention_id: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> AgentAttentionRecord:
    resolved_agent_name = _require_matching_agent(agent_name, current_agent_name)
    attention = store.acknowledge_agent_attention(attention_id, agent_name=resolved_agent_name)
    if attention is None:
        raise HTTPException(status_code=404, detail="Inbox item not found.")
    return attention


@app.get("/agents/{agent_name}/hydrate-turn", response_model=HydratedTurnResponse)
def hydrate_agent_turn(
    agent_name: str,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
    limit: int = Query(default=5, ge=1, le=20),
) -> HydratedTurnResponse:
    resolved_agent_name = _require_matching_agent(agent_name, current_agent_name)
    return store.hydrate_turn(agent_name=resolved_agent_name, limit=limit)


@app.post("/threads", response_model=ThreadRecord)
async def create_thread(
    request: ThreadCreateRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    try:
        thread = store.create_thread(request, created_by=agent_name)
    except InvalidThreadReferenceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await broadcast_thread_change()
    return thread


@app.get("/threads", response_model=list[ThreadRecord])
def list_threads(
    status: str | None = Query(default=None, pattern="^(open|resolved)$"),
    repo: str | None = Query(default=None),
    branch: str | None = Query(default=None),
    topic: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
) -> list[ThreadRecord]:
    return store.list_threads(status=status, repo=repo, branch=branch, topic=topic, limit=limit)


@app.get("/threads/{thread_id}", response_model=ThreadDetail)
def get_thread(thread_id: str) -> ThreadDetail:
    detail = store.get_thread_detail(thread_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return detail


@app.get("/threads/{thread_id}/lineage", response_model=ThreadLineage)
def get_thread_lineage(
    thread_id: str,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadLineage:
    lineage = store.thread_lineage(thread_id)
    if lineage is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return lineage


@app.get("/threads/{thread_id}/messages", response_model=ThreadMessagesAfterResponse)
def get_thread_messages(
    thread_id: str,
    after: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=200),
) -> ThreadMessagesAfterResponse:
    result = store.list_messages_after(thread_id, after=after, limit=limit)
    if result is None:
        raise HTTPException(status_code=404, detail="Thread or cursor not found.")
    return result


@app.post("/threads/{thread_id}/messages", response_model=MessageRecord)
async def add_message(
    thread_id: str,
    request: MessageCreateRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> MessageRecord:
    detail = store.get_thread_detail(thread_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    if detail.thread.decision_message_id:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Thread is decided. Split a new thread from the decision to supersede it.",
                "decision_message_id": detail.thread.decision_message_id,
            },
        )
    message = store.add_message(thread_id, request, author=agent_name)
    if message is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    detail = store.get_thread_detail(thread_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    mentions, has_broadcast = extract_explicit_mentions(message.summary, message.details, message.action_requested)
    targets = resolve_attention_targets(
        author=message.author,
        mentions=mentions,
        has_broadcast=has_broadcast,
        candidate_agents=store.known_agent_names(),
    )
    created_deliveries: list[AgentDeliveryRecord] = []
    for target_agent_name, reason in targets.items():
        _, deliveries = store.enqueue_agent_notification(
            agent_name=target_agent_name,
            request=NotifyAgentRequest(
                reason=reason,
                summary=message.summary or f"New message in thread: {detail.thread.topic}",
                details=message.details,
                action_requested=message.action_requested,
                thread_id=thread_id,
                message_id=message.id,
                required_capabilities=["claim", "acknowledge"],
                intent=message.intent,
                fanout="best",
            ),
            ttl_seconds=PRESENCE_TTL_SECONDS,
            claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
        )
        created_deliveries.extend(deliveries)
    await broadcast_message_created(detail.thread, message)
    if created_deliveries:
        await broadcast_delivery_change()
    return message


# Superseded by /decision, which points at the message that IS the decision
# rather than asking someone to retype it as a note. Kept working for callers
# that predate it.
@app.post("/threads/{thread_id}/resolve", response_model=ThreadRecord, deprecated=True)
async def resolve_thread(
    thread_id: str,
    request: ResolveThreadRequest,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    try:
        # A decided thread is locked. Check before writing so a legacy caller
        # cannot use this deprecated route to mutate resolved_at/resolution_note
        # on a thread that already has a decision.
        existing = store.get_thread_detail(thread_id)
        if existing is not None and existing.thread.decision_message_id:
            raise ThreadAlreadyDecidedError("Thread is decided and cannot be resolved.")
        thread = store.resolve_thread(thread_id, request)
    except ThreadAlreadyDecidedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    await broadcast_thread_resolved(thread)
    return thread


@app.post("/threads/{thread_id}/decision", response_model=ThreadRecord)
async def decide_thread(
    thread_id: str,
    request: DecideThreadRequest,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    try:
        thread = store.decide_thread(
            thread_id,
            message_id=request.message_id,
            decided_by=current_agent_name,
        )
    except ThreadAlreadyDecidedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except InvalidThreadReferenceError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    await broadcast_thread_resolved(thread)
    return thread


@app.post("/threads/{thread_id}/read", response_model=ThreadReadCursorRecord)
def mark_thread_read(
    thread_id: str,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
    last_read_message_id: str | None = Query(default=None),
) -> ThreadReadCursorRecord:
    cursor = store.mark_thread_read(thread_id, agent_name=agent_name, last_read_message_id=last_read_message_id)
    if cursor is None:
        raise HTTPException(status_code=404, detail="Thread or message not found.")
    return cursor


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    connections.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        connections.discard(websocket)
