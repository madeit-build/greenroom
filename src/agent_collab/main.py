from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse

from agent_collab.config import APP_NAME, AUTH_TOKEN, DATABASE_URL, DB_PATH, DEFAULT_AGENT_NAME, PRESENCE_TTL_SECONDS
from agent_collab.models import (
    MessageCreateRequest,
    MessageAuthor,
    MessageRecord,
    PresenceHeartbeatRequest,
    PresenceRecord,
    ResolveThreadRequest,
    ThreadCreateRequest,
    ThreadDetail,
    ThreadRecord,
)
from agent_collab.postgres_store import PostgresCollaborationStore
from agent_collab.security import require_agent_identity
from agent_collab.store import CollaborationStore, CollaborationStoreProtocol
from agent_collab.ui import HTML

app = FastAPI(title=APP_NAME, version="0.1.0")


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


async def _broadcast(payload: dict[str, str]) -> None:
    stale_connections: list[WebSocket] = []
    for connection in connections:
        try:
            await connection.send_json(payload)
        except RuntimeError:
            stale_connections.append(connection)
    for connection in stale_connections:
        connections.discard(connection)


@app.get("/", response_class=HTMLResponse)
def home() -> str:
    return HTML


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


@app.get("/presence", response_model=list[PresenceRecord])
def list_presence() -> list[PresenceRecord]:
    return store.list_presence(ttl_seconds=PRESENCE_TTL_SECONDS)


@app.post("/presence/heartbeat", response_model=PresenceRecord)
async def heartbeat_presence(
    request: PresenceHeartbeatRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> PresenceRecord:
    presence = store.heartbeat_presence(agent_name=agent_name, request=request)
    await broadcast_presence_change()
    return presence


@app.post("/threads", response_model=ThreadRecord)
async def create_thread(
    request: ThreadCreateRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    thread = store.create_thread(request, created_by=agent_name)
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


@app.post("/threads/{thread_id}/messages", response_model=MessageRecord)
async def add_message(
    thread_id: str,
    request: MessageCreateRequest,
    agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> MessageRecord:
    message = store.add_message(thread_id, request, author=agent_name)
    if message is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    await broadcast_thread_change()
    return message


@app.post("/threads/{thread_id}/resolve", response_model=ThreadRecord)
async def resolve_thread(
    thread_id: str,
    request: ResolveThreadRequest,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    thread = store.resolve_thread(thread_id, request)
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    await broadcast_thread_change()
    return thread


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    connections.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        connections.discard(websocket)
