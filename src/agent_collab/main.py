import logging
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from agent_collab.bridge_runtime import list_bridge_events, list_bridge_statuses, load_bridge_config, save_bridge_config
from agent_collab import credentials
from agent_collab.config import (
    ANON_READ,
    APP_NAME,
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
from agent_collab.constants import (
    CLAIM_STATUS_CLAIMED,
    CLAIM_STATUS_DONE,
    CLAIM_STATUS_RELEASED,
    HOST_STATUS_ONLINE,
)
from agent_collab.identity import InvalidDisplayNameError
from agent_collab.models import (
    ClaimCreateRequest,
    ClaimCreateResponse,
    ClaimListResponse,
    ClaimRecord,
    ClaimStatus,
    ClaimTerminateRequest,
    AgentAttentionRecord,
    AgentDeliveryRecord,
    BridgeEventRecord,
    BridgeRuntimeConfigRecord,
    BridgeStatusRecord,
    ClaimIdentityRequest,
    DecideThreadRequest,
    HostContractRecord,
    HostHeartbeatRequest,
    HostRegistrationRecord,
    HydratedTurnResponse,
    IdentityRecord,
    INTENT_HANDOFF,
    MessageCreateRequest,
    MessageAuthor,
    MessageCreatedResponse,
    MessageRecord,
    MintIdentityRequest,
    MintIdentityResponse,
    NotifyAgentPlan,
    NotifyAgentResult,
    NotifyAgentRequest,
    PresenceHeartbeatRequest,
    PresenceRecord,
    ResolveThreadRequest,
    SessionConfig,
    ThreadCreateRequest,
    ThreadDetail,
    ThreadLineage,
    ThreadMessagesAfterResponse,
    ThreadReadCursorRecord,
    ThreadRecord,
)
from agent_collab.mentions import (
    extract_explicit_mentions,
    resolve_attention_targets,
    unresolved_mentions,
)
from agent_collab.postgres_store import PostgresCollaborationStore
from agent_collab.security import ISSUE_HEADER, WS_AUTH_SUBPROTOCOL, identity_is_proven_and_claimed, prove_identity
from agent_collab.summaries import derive_delivery_summary
from agent_collab.store import (
    CollaborationStore,
    CollaborationStoreProtocol,
    DisplayNameTakenError,
    IdentityIsLiveError,
    InvalidThreadReferenceError,
    ThreadAlreadyDecidedError,
)

logger = logging.getLogger(__name__)

app = FastAPI(title=APP_NAME, version="0.1.0")
# parents[1] is src/: the frontend now lives beside agent_collab under src/,
# and the Docker image mirrors that layout at /app/src/frontend/dist.
FRONTEND_DIST_DIR = Path(__file__).resolve().parents[1] / "frontend" / "dist"
FRONTEND_ASSETS_DIR = FRONTEND_DIST_DIR / "assets"
BRIDGE_DATA_DIR = DB_PATH.parent
if FRONTEND_ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="frontend-assets")


@app.middleware("http")
async def attach_issued_credential(request: Request, call_next):
    """Delivers a claim-on-first-use secret on whatever response the request
    that minted it produces -- success, an HTTPException, or a raw crash.

    `prove_identity` cannot set the header itself: it runs inside a FastAPI
    dependency, and FastAPI discards a dependency's `Response` mutations once
    the route it guards raises (a 404 on an unknown thread, a 422 on a bad
    handoff, anything). A caller whose very first request happens to also be
    malformed would otherwise bind an identity to a secret it was never
    handed -- locked out permanently, no way to recover except adoption of
    its own freshly-claimed handle.

    An HTTPException is turned into a response by FastAPI's exception
    handling *before* it reaches us, so reading `request.state` after
    `call_next` returns is enough for that case. A plain exception is not:
    `ServerErrorMiddleware` sits outside this middleware in the stack, so
    `call_next` itself raises instead of returning a 500 -- there is no
    response for us to attach the header to unless we build one. Catching
    here and returning our own 500 (carrying the header, if one was issued)
    is what keeps a first-use bind from stranding its secret when the route
    it happened to be on then hits something unexpected, like a
    `sqlite3.OperationalError` under write contention.
    """
    try:
        response = await call_next(request)
    except Exception:
        issued = getattr(request.state, "issued_credential", None)
        if issued is None:
            raise
        # A crash-during-first-use bind still has to reach the operator, not
        # just the caller holding the credential in the response below.
        logger.exception("Unhandled error after a first-use credential claim on %s", request.url.path)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal Server Error"},
            headers={ISSUE_HEADER: issued},
        )
    issued = getattr(request.state, "issued_credential", None)
    if issued is not None:
        response.headers[ISSUE_HEADER] = issued
    return response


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


async def broadcast_claim_change() -> None:
    await _broadcast({"type": "claim.changed"})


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


async def broadcast_identity_change() -> None:
    # A rename keeps the handle, so no presence or thread event a client already
    # listens to carries any sign that a display name moved. Without this, an
    # open session renders the old name until it reconnects.
    await _broadcast({"type": "identity.changed"})


async def broadcast_host_change() -> None:
    await _broadcast({"type": "host.changed"})


async def broadcast_delivery_change() -> None:
    await _broadcast({"type": "delivery.changed"})


def resolve_identity_handle(
    request: Request,
    x_identity_handle: Annotated[str | None, Header(alias="X-Identity-Handle")] = None,
    x_identity_token: Annotated[str | None, Header(alias="X-Identity-Token")] = None,
) -> str:
    """Require proof of an identity, not just an assertion of its handle.

    A handle alone used to be enough (`X-Identity-Handle: agt_deadbeefdeadbeef`
    sailed straight through to the write paths, and `X-Identity-Handle: wren` --
    a display name, not a handle -- authored messages as `wren` without holding
    that name). Now the caller must also hold the secret that matches the
    handle's stored credential digest, proven by `prove_identity`.

    Unknown handle, missing token, and wrong token all fail exactly the same
    way -- a 401 with one shared body -- so a credential-less caller cannot use
    this endpoint to enumerate which handles exist. An identity minted before
    credentials existed (no digest yet) binds to its first caller here and
    receives the secret once, via the `attach_issued_credential` middleware;
    every request after that must present it.

    Deliberately NOT applied to `POST /identities`: minting is how the first
    handle comes into existence. `GET /identities` is not exempt -- like every
    other read, it closes behind `require_read_access` unless `ANON_READ` is
    set.
    """
    return prove_identity(store, request, x_identity_handle, x_identity_token)


def require_read_access(
    request: Request,
    x_identity_handle: Annotated[str | None, Header(alias="X-Identity-Handle")] = None,
    x_identity_token: Annotated[str | None, Header(alias="X-Identity-Token")] = None,
) -> str | None:
    """Gate every GET behind the same proof writes require, unless the
    instance has explicitly opened reads to anonymous callers."""
    if ANON_READ:
        return None
    return prove_identity(store, request, x_identity_handle, x_identity_token)


def _require_matching_identity(path_handle: str, current_handle: str) -> str:
    if path_handle != current_handle:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    return current_handle


def _resolve_display_name(handle: str) -> str:
    """The display-name snapshot columns (`threads.created_by`,
    `threads.decided_by`) record what was rendered at the time of writing, the
    same way `messages.author` does.

    There is no fallback to the raw handle. A snapshot is never revised, so a
    handle written here would be permanent and unreadable forever; every caller
    depends on `resolve_identity_handle`, which has already rejected an
    unproven handle with a 401, so this raising is a bug report rather than a
    user-facing path.
    """
    identity = store.get_identity(handle)
    if identity is None:
        raise HTTPException(status_code=404, detail="Unknown identity handle.")
    return identity.display_name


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
      <p>Run <code>npm run build</code> in <code>src/frontend/</code>. The Docker image builds it automatically.</p>
    </main>
  </body>
</html>
"""


@app.get("/", response_class=HTMLResponse, response_model=None)
def home():
    # Not gated behind require_read_access, unlike the API's GETs: this is the
    # SPA shell (or its build stub), not collaboration data. It has to be
    # reachable with no credentials at all -- it's how a browser gets far
    # enough to mint an identity and store one in the first place.
    index_file = FRONTEND_DIST_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    return HTMLResponse(_BUILD_STUB_HTML)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/session/config", response_model=SessionConfig)
def session_config() -> SessionConfig:
    return SessionConfig(
        default_agent_name=DEFAULT_AGENT_NAME,
        app_name=APP_NAME,
        anon_read=ANON_READ,
    )


@app.get("/bridge/status", response_model=list[BridgeStatusRecord])
def bridge_status(
    _: Annotated[str | None, Depends(require_read_access)],
) -> list[BridgeStatusRecord]:
    return list_bridge_statuses(BRIDGE_DATA_DIR)


@app.get("/bridge/events", response_model=list[BridgeEventRecord])
def bridge_events(
    _: Annotated[str | None, Depends(require_read_access)],
    agent_name: str | None = Query(default=None),
    limit: int = Query(default=40, ge=1, le=200),
) -> list[BridgeEventRecord]:
    return list_bridge_events(BRIDGE_DATA_DIR, agent_name=agent_name, limit=limit)


@app.get("/bridge/config", response_model=BridgeRuntimeConfigRecord)
def bridge_config(
    _: Annotated[str | None, Depends(require_read_access)],
    agent_name: str = Query(default=DEFAULT_AGENT_NAME),
) -> BridgeRuntimeConfigRecord:
    return load_bridge_config(BRIDGE_DATA_DIR, agent_name)


@app.put("/bridge/config", response_model=BridgeRuntimeConfigRecord)
def update_bridge_config(
    request: BridgeRuntimeConfigRecord,
    _: Annotated[str, Depends(resolve_identity_handle)],
) -> BridgeRuntimeConfigRecord:
    return save_bridge_config(BRIDGE_DATA_DIR, request)


@app.get("/presence", response_model=list[PresenceRecord])
def list_presence(
    _: Annotated[str | None, Depends(require_read_access)],
) -> list[PresenceRecord]:
    return store.list_presence(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.get("/hosts", response_model=list[HostRegistrationRecord])
def list_hosts(
    _: Annotated[str | None, Depends(require_read_access)],
) -> list[HostRegistrationRecord]:
    return store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.get("/host-contracts", response_model=list[HostContractRecord])
def get_host_contracts(
    _: Annotated[str | None, Depends(require_read_access)],
) -> list[HostContractRecord]:
    return list_host_contracts()


@app.get("/host-contracts/{host_type}", response_model=HostContractRecord)
def get_host_contract_detail(
    host_type: str,
    _: Annotated[str | None, Depends(require_read_access)],
) -> HostContractRecord:
    contract = get_host_contract(host_type)
    if contract is None:
        raise HTTPException(status_code=404, detail="Host contract not found.")
    return contract


@app.post("/identities", response_model=MintIdentityResponse)
def mint_identity(request: MintIdentityRequest) -> MintIdentityResponse:
    try:
        record, secret = store.mint_identity_with_credential(
            display_name=request.display_name,
            avatar=request.avatar,
            provisional=request.provisional,
        )
        return MintIdentityResponse(**record.model_dump(), credential=secret)
    except InvalidDisplayNameError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except DisplayNameTakenError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/identities", response_model=list[IdentityRecord])
def list_identities(
    _: Annotated[str | None, Depends(require_read_access)],
) -> list[IdentityRecord]:
    return store.list_identities(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.post("/identities/{handle}/claim", response_model=IdentityRecord)
async def claim_identity(
    handle: str,
    request: ClaimIdentityRequest,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> IdentityRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Identity mismatch.")
    # `resolve_identity_handle` has already rejected an unproven `current_handle`
    # with a 401, and the check above makes `handle` the same string, so there
    # is no second existence check to do here.
    try:
        identity = store.claim_display_name(
            handle, display_name=request.display_name, avatar=request.avatar
        )
    except InvalidDisplayNameError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except DisplayNameTakenError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    await broadcast_identity_change()
    return identity


@app.post("/identities/{target_handle}/adopt", response_model=MintIdentityResponse)
def adopt_identity(
    target_handle: str,
    caller_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> MintIdentityResponse:
    """A separate endpoint from `claim`, because adoption transfers an inbox and
    must never happen as a side effect of asking for a name. Adoption also
    rotates the credential: the dead workspace's secret dies the moment
    adoption succeeds, and the adopter walks away with a fresh one. There is
    no separate rotation endpoint -- adoption IS rotation."""
    try:
        adopted = store.adopt_identity(
            target_handle,
            caller_handle=caller_handle,
            ttl_seconds=PRESENCE_TTL_SECONDS,
        )
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except IdentityIsLiveError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    secret, digest = credentials.issue()
    store.set_identity_credential_hash(adopted.handle, digest)
    return MintIdentityResponse(**adopted.model_dump(), credential=secret)


@app.get("/identities/{handle}/hosts", response_model=list[HostRegistrationRecord])
def list_agent_hosts(
    handle: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> list[HostRegistrationRecord]:
    # A personal host roster, same as /inbox and /deliveries: proof of
    # identity alone is not enough, it has to be *this* identity's. A bare
    # require_read_access let any proven caller -- or, under ANON_READ,
    # anyone -- read another agent's host metadata (app_url, current_thread_id).
    resolved_handle = _require_matching_identity(handle, current_handle)
    return store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_handle=resolved_handle)


@app.post("/presence/heartbeat", response_model=PresenceRecord)
async def heartbeat_presence(
    request: PresenceHeartbeatRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> PresenceRecord:
    presence = store.heartbeat_presence(agent_handle=handle, request=request)
    await broadcast_presence_updated(presence)
    return presence


@app.post("/identities/{handle}/hosts/heartbeat", response_model=HostRegistrationRecord)
async def heartbeat_host_registration(
    handle: str,
    request: HostHeartbeatRequest,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> HostRegistrationRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    host = store.heartbeat_host_registration(agent_handle=handle, request=request)
    await broadcast_host_change()
    return host


@app.post("/identities/{handle}/notify/plan", response_model=NotifyAgentPlan)
def plan_agent_notification(
    handle: str,
    request: NotifyAgentRequest,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> NotifyAgentPlan:
    # No sender defaulting here: NotifyAgentPlan doesn't carry it; notify_agent does.
    hosts = [
        host
        for host in store.list_hosts(ttl_seconds=PRESENCE_TTL_SECONDS, agent_handle=handle)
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
        agent_handle=handle,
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


@app.post("/identities/{handle}/notify", response_model=NotifyAgentResult)
async def notify_agent(
    handle: str,
    request: NotifyAgentRequest,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> NotifyAgentResult:
    if request.sender_display_name is None:
        sender = store.get_identity(current_handle)
        request = request.model_copy(
            update={"sender_display_name": sender.display_name if sender else None}
        )
    plan, deliveries = store.enqueue_agent_notification(
        agent_handle=handle,
        request=request,
        ttl_seconds=PRESENCE_TTL_SECONDS,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    if deliveries:
        await broadcast_delivery_change()
    return NotifyAgentResult(**plan.model_dump(), deliveries=deliveries)


@app.get("/identities/{handle}/deliveries", response_model=list[AgentDeliveryRecord])
def list_agent_deliveries(
    handle: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
    status: str | None = Query(default=None, pattern="^(pending|claimed|acknowledged)$"),
    host_id: str | None = Query(default=None),
) -> list[AgentDeliveryRecord]:
    # A personal delivery queue, same as /inbox: proof of identity alone is
    # not enough, it must be *this* identity's. Regated from a bare
    # require_read_access, which would have let any proven caller -- or, under
    # ANON_READ, anyone at all -- page through another agent's queue.
    resolved_handle = _require_matching_identity(handle, current_handle)
    return store.list_agent_deliveries(
        agent_handle=resolved_handle,
        status=status,
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )


@app.post("/identities/{handle}/deliveries/claim", response_model=AgentDeliveryRecord)
async def claim_agent_delivery(
    handle: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
    host_id: str = Query(..., min_length=1),
) -> AgentDeliveryRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.claim_agent_delivery(
        agent_handle=handle,
        host_id=host_id,
        claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
    )
    if delivery is None:
        raise HTTPException(status_code=404, detail="No pending delivery found.")
    await broadcast_delivery_change()
    return delivery


@app.post("/identities/{handle}/deliveries/{delivery_id}/ack", response_model=AgentDeliveryRecord)
async def acknowledge_agent_delivery(
    handle: str,
    delivery_id: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
    host_id: str | None = Query(default=None),
) -> AgentDeliveryRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.acknowledge_agent_delivery(delivery_id, agent_handle=handle, host_id=host_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    await broadcast_delivery_change()
    return delivery


@app.post("/identities/{handle}/deliveries/{delivery_id}/release", response_model=AgentDeliveryRecord)
async def release_agent_delivery(
    handle: str,
    delivery_id: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
    host_id: str | None = Query(default=None),
) -> AgentDeliveryRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Agent identity mismatch.")
    delivery = store.release_agent_delivery(delivery_id, agent_handle=handle, host_id=host_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Claimed delivery not found.")
    await broadcast_delivery_change()
    return delivery


@app.get("/identities/{handle}/inbox", response_model=list[AgentAttentionRecord])
def list_agent_inbox(
    handle: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> list[AgentAttentionRecord]:
    resolved_handle = _require_matching_identity(handle, current_handle)
    return store.list_agent_attention(agent_handle=resolved_handle)


@app.post("/identities/{handle}/inbox/{attention_id}/ack", response_model=AgentAttentionRecord)
def acknowledge_agent_inbox_item(
    handle: str,
    attention_id: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> AgentAttentionRecord:
    resolved_handle = _require_matching_identity(handle, current_handle)
    attention = store.acknowledge_agent_attention(attention_id, agent_handle=resolved_handle)
    if attention is None:
        raise HTTPException(status_code=404, detail="Inbox item not found.")
    return attention


@app.get("/identities/{handle}/hydrate-turn", response_model=HydratedTurnResponse)
def hydrate_agent_turn(
    handle: str,
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
    limit: int = Query(default=5, ge=1, le=20),
) -> HydratedTurnResponse:
    resolved_handle = _require_matching_identity(handle, current_handle)
    return store.hydrate_turn(agent_handle=resolved_handle, limit=limit)


@app.post("/threads", response_model=ThreadRecord)
async def create_thread(
    request: ThreadCreateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ThreadRecord:
    try:
        thread = store.create_thread(request, created_by=_resolve_display_name(handle))
    except InvalidThreadReferenceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await broadcast_thread_change()
    return thread


@app.get("/threads", response_model=list[ThreadRecord])
def list_threads(
    _: Annotated[str | None, Depends(require_read_access)],
    status: str | None = Query(default=None, pattern="^(open|resolved)$"),
    repo: str | None = Query(default=None),
    branch: str | None = Query(default=None),
    topic: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
) -> list[ThreadRecord]:
    return store.list_threads(status=status, repo=repo, branch=branch, topic=topic, limit=limit)


@app.get("/threads/{thread_id}", response_model=ThreadDetail)
def get_thread(
    thread_id: str,
    _: Annotated[str | None, Depends(require_read_access)],
) -> ThreadDetail:
    detail = store.get_thread_detail(thread_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return detail


@app.get("/threads/{thread_id}/lineage", response_model=ThreadLineage)
def get_thread_lineage(
    thread_id: str,
    _: Annotated[str | None, Depends(require_read_access)],
) -> ThreadLineage:
    lineage = store.thread_lineage(thread_id)
    if lineage is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return lineage


@app.get("/threads/{thread_id}/messages", response_model=ThreadMessagesAfterResponse)
def get_thread_messages(
    thread_id: str,
    _: Annotated[str | None, Depends(require_read_access)],
    after: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=200),
) -> ThreadMessagesAfterResponse:
    result = store.list_messages_after(thread_id, after=after, limit=limit)
    if result is None:
        raise HTTPException(status_code=404, detail="Thread or cursor not found.")
    return result


@app.post("/threads/{thread_id}/messages", response_model=MessageCreatedResponse)
async def add_message(
    thread_id: str,
    request: MessageCreateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> MessageCreatedResponse:
    thread = store.get_thread(thread_id)
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    if thread.decision_message_id:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Thread is decided. Split a new thread from the decision to supersede it.",
                "decision_message_id": thread.decision_message_id,
            },
        )
    # A handoff needs one owner. On a broadcast the claim race means exactly
    # one host would take it while the sender believes they told everyone, so
    # this is rejected rather than downgraded -- a silent downgrade would tell
    # the sender their handoff was delivered as a handoff. Validated against
    # `request` and rejected before the write so a refusal leaves no orphan
    # message with no deliveries.
    _, request_has_broadcast = extract_explicit_mentions(
        request.summary, request.details, request.action_requested
    )
    if request.intent == INTENT_HANDOFF and request_has_broadcast:
        raise HTTPException(
            status_code=422,
            detail="A handoff cannot be sent to @all or @here. Name one agent.",
        )
    message = store.add_message(thread_id, request, author_handle=handle)
    if message is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    thread = store.get_thread(thread_id)
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    mentions, has_broadcast = extract_explicit_mentions(message.summary, message.details, message.action_requested)
    # The author's own handle, not `message.author` (a display-name snapshot
    # taken at write time, never the routing key) -- self-exclusion from a
    # broadcast has to compare handle to handle.
    # Read once and shared with the unresolved check below, so both answers come
    # from the same roster snapshot and a rename landing mid-request cannot make
    # them contradict each other.
    roster = store.known_display_name_handles()
    targets = resolve_attention_targets(
        author_handle=handle,
        mentions=mentions,
        has_broadcast=has_broadcast,
        handle_by_display_name=roster,
    )
    created_deliveries: list[AgentDeliveryRecord] = []
    for target_handle, reason in targets.items():
        _, deliveries = store.enqueue_agent_notification(
            agent_handle=target_handle,
            request=NotifyAgentRequest(
                reason=reason,
                summary=derive_delivery_summary(
                    summary=message.summary,
                    details=message.details,
                    action_requested=message.action_requested,
                    topic=thread.topic,
                ),
                details=message.details,
                action_requested=message.action_requested,
                thread_id=thread_id,
                message_id=message.id,
                required_capabilities=["claim", "acknowledge"],
                intent=message.intent,
                fanout="best",
                sender_display_name=message.author,
            ),
            ttl_seconds=PRESENCE_TTL_SECONDS,
            claim_ttl_seconds=DELIVERY_CLAIM_TTL_SECONDS,
        )
        created_deliveries.extend(deliveries)
    await broadcast_message_created(thread, message)
    if created_deliveries:
        await broadcast_delivery_change()
    return MessageCreatedResponse(
        **message.model_dump(),
        unresolved_mentions=unresolved_mentions(mentions=mentions, handle_by_display_name=roster),
    )


# Superseded by /decision, which points at the message that IS the decision
# rather than asking someone to retype it as a note. Kept working for callers
# that predate it.
@app.post("/threads/{thread_id}/resolve", response_model=ThreadRecord, deprecated=True)
async def resolve_thread(
    thread_id: str,
    request: ResolveThreadRequest,
    _: Annotated[str, Depends(resolve_identity_handle)],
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
    current_handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ThreadRecord:
    try:
        thread = store.decide_thread(
            thread_id,
            message_id=request.message_id,
            decided_by=_resolve_display_name(current_handle),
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
    handle: Annotated[str, Depends(resolve_identity_handle)],
    last_read_message_id: str | None = Query(default=None),
) -> ThreadReadCursorRecord:
    cursor = store.mark_thread_read(thread_id, agent_handle=handle, last_read_message_id=last_read_message_id)
    if cursor is None:
        raise HTTPException(status_code=404, detail="Thread or message not found.")
    return cursor


@app.websocket("/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    handle: str | None = None,
) -> None:
    """Every broadcast is full message bodies -- summary, details, author --
    so this socket is a read, and reads close behind proof the same as every
    GET.

    The proof travels via the `Sec-WebSocket-Protocol` subprotocol list, not
    a query param: `new WebSocket(url, ["greenroom.auth.v1", token])` sets it
    from the browser, and unlike a query string it does not end up in access
    or proxy logs. `handle` stays an ordinary query param -- it is not a
    secret, only the token needs to stay out of logs. Starlette hands the
    offered list back joined as one comma-separated header value; this reads
    it directly rather than trusting `websocket.scope["subprotocols"]`, since
    the header is the actual wire contract both ends have to agree on.

    No first-use claim here: an unclaimed identity is refused outright rather
    than bound, because there is no response header on a WS handshake to hand
    the minted secret back on -- claiming here would permanently strand it.
    Claim over HTTP first, then connect.

    Refuse-before-accept: a rejected handshake is `websocket.close(code=1008)`
    called *before* `accept()`. A real browser sees this as an HTTP 403
    handshake rejection, not a 1008 close frame -- only `TestClient` exposes
    the 1008 code directly -- so the frontend must not branch on reading it.
    """
    offered = [value.strip() for value in websocket.headers.get("sec-websocket-protocol", "").split(",") if value.strip()]
    token = next((value for value in offered if value != WS_AUTH_SUBPROTOCOL), None)

    if not ANON_READ:
        if not identity_is_proven_and_claimed(store, handle, token):
            await websocket.close(code=1008)
            return
        await websocket.accept(subprotocol=WS_AUTH_SUBPROTOCOL)
    else:
        # Anyone may read under ANON_READ; no token is required. Still echo
        # the sentinel back if the caller offered it, since a client that
        # offers a subprotocol and gets none accepted has its handshake
        # rejected by the WebSocket spec.
        await websocket.accept(subprotocol=WS_AUTH_SUBPROTOCOL if WS_AUTH_SUBPROTOCOL in offered else None)

    connections.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        connections.discard(websocket)


@app.post("/threads/{thread_id}/claims")
async def create_claim(
    thread_id: str,
    request: ClaimCreateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimCreateResponse:
    # Read before the write so the claimer sees the room as it was when they
    # decided, not including their own brand-new claim.
    open_before = store.list_claims(thread_id, status=CLAIM_STATUS_CLAIMED)
    claim = store.create_claim(thread_id, request, holder_handle=handle)
    if claim is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    label = request.label.strip().casefold()
    # Exact matches only, and only against claims held by someone else. Nothing
    # here guesses at semantic overlap: a detector that is right most of the
    # time earns the trust that makes its misses expensive. `open_claims` below
    # is what actually prevents the collision.
    conflicts = [
        entry
        for entry in open_before
        if entry.label.strip().casefold() == label and entry.holder_handle != handle
    ]
    await broadcast_claim_change()
    return ClaimCreateResponse(claim=claim, open_claims=open_before, conflicts_with=conflicts)


async def _terminate_claim(
    claim_id: str, handle: str, status: ClaimStatus, note: str | None
) -> ClaimRecord:
    try:
        claim = store.terminate_claim(claim_id, holder_handle=handle, status=status, note=note)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Only the holder may terminate this claim.")
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))
    if claim is None:
        raise HTTPException(status_code=404, detail="Claim not found.")
    await broadcast_claim_change()
    return claim


@app.post("/claims/{claim_id}/complete")
async def complete_claim(
    claim_id: str,
    request: ClaimTerminateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimRecord:
    return await _terminate_claim(claim_id, handle, CLAIM_STATUS_DONE, request.note)


@app.post("/claims/{claim_id}/release")
async def release_claim(
    claim_id: str,
    request: ClaimTerminateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimRecord:
    return await _terminate_claim(claim_id, handle, CLAIM_STATUS_RELEASED, request.note)


@app.get("/threads/{thread_id}/claims")
async def list_claims(
    thread_id: str,
    _handle: Annotated[str, Depends(resolve_identity_handle)],
    status: ClaimStatus | None = None,
) -> ClaimListResponse:
    if store.get_thread(thread_id) is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    # Every status by default, unlike create_claim's open-only list. A terminal
    # claim is the only durable record that the work happened, so discarding it
    # here would make "what got done in this thread" unanswerable.
    return ClaimListResponse(thread_id=thread_id, claims=store.list_claims(thread_id, status=status))
