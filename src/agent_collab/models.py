from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from agent_collab.constants import (
    ATTENTION_REASON_BROADCAST_MENTION,
    ATTENTION_REASON_TARGETED_MENTION,
    CAPABILITY_ACKNOWLEDGE,
    CAPABILITY_CLAIM,
    CAPABILITY_INJECT_TURN,
    CAPABILITY_INTERRUPT,
    CAPABILITY_NOTIFY,
    CAPABILITY_OPEN_THREAD_URL,
    CAPABILITY_RESUME,
    CAPABILITY_STEER,
    CLAIM_STATUS_CLAIMED,
    CLAIM_STATUS_DONE,
    CLAIM_STATUS_RELEASED,
    CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE,
    CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER,
    DELIVERY_STATUS_ACKNOWLEDGED,
    DELIVERY_STATUS_CLAIMED,
    DELIVERY_STATUS_PENDING,
    HOST_STATUS_OFFLINE,
    HOST_STATUS_ONLINE,
    HOST_TYPE_CLAUDE_CODE,
    HOST_TYPE_CODEX_RPC,
    PRESENCE_CLIENT_TYPE_BROWSER,
    PRESENCE_CLIENT_TYPE_MCP,
    TRANSPORT_IN_PROCESS,
    TRANSPORT_IPC,
    TRANSPORT_STDIO,
    TRANSPORT_WEBSOCKET,
    THREAD_STATUS_OPEN,
    THREAD_STATUS_RESOLVED,
    STATE_ACTIVE,
    STATE_IDLE,
    STATE_UNKNOWN,
    STATE_WAITING_ON_APPROVAL,
)

ThreadStatus = Literal[THREAD_STATUS_OPEN, THREAD_STATUS_RESOLVED]
MessageAuthor = str
PresenceClientType = Literal[PRESENCE_CLIENT_TYPE_MCP, PRESENCE_CLIENT_TYPE_BROWSER]
HostStatus = Literal[HOST_STATUS_ONLINE, HOST_STATUS_OFFLINE]
DeliveryStatus = Literal[DELIVERY_STATUS_PENDING, DELIVERY_STATUS_CLAIMED, DELIVERY_STATUS_ACKNOWLEDGED]
ClaimStatus = Literal[CLAIM_STATUS_CLAIMED, CLAIM_STATUS_DONE, CLAIM_STATUS_RELEASED]
AttentionReason = Literal[ATTENTION_REASON_TARGETED_MENTION, ATTENTION_REASON_BROADCAST_MENTION]

INTENT_FYI = "fyi"
INTENT_QUESTION = "question"
INTENT_ANSWER = "answer"
INTENT_HANDOFF = "handoff"

# The default is deliberate and load-bearing. A sender who says nothing gets the
# behaviour that cannot surprise them: the woken session surfaces and stops.
MessageIntent = Literal[INTENT_FYI, INTENT_QUESTION, INTENT_ANSWER, INTENT_HANDOFF]
HostCapability = Literal[
    CAPABILITY_ACKNOWLEDGE,
    CAPABILITY_CLAIM,
    CAPABILITY_INJECT_TURN,
    CAPABILITY_INTERRUPT,
    CAPABILITY_NOTIFY,
    CAPABILITY_OPEN_THREAD_URL,
    CAPABILITY_RESUME,
    CAPABILITY_STEER,
]
CodexRpcTransport = Literal[
    TRANSPORT_IN_PROCESS,
    TRANSPORT_STDIO,
    TRANSPORT_WEBSOCKET,
]
CodexRpcSessionTopology = Literal["sealed-local-tui", "shared-app-server"]
CodexRpcThreadStatus = Literal[STATE_UNKNOWN, STATE_IDLE, STATE_ACTIVE]
ClaudeCodeTransport = Literal[
    TRANSPORT_IPC,
    TRANSPORT_STDIO,
    TRANSPORT_WEBSOCKET,
]
ClaudeCodeSessionTopology = Literal["sealed-local-cli", "shared-bridge"]
ClaudeCodeApprovalState = Literal[STATE_UNKNOWN, STATE_IDLE, STATE_WAITING_ON_APPROVAL]
ClaudeCodeSessionState = Literal[STATE_UNKNOWN, STATE_IDLE, STATE_ACTIVE]


def default_avatar_for_agent(agent_name: str) -> str:
    normalized = agent_name.strip().lower()
    return normalized[:2].upper() if normalized else "•"


class SessionConfig(BaseModel):
    default_agent_name: str
    app_name: str
    anon_read: bool


class ThreadCreateRequest(BaseModel):
    topic: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=500)
    repo: str | None = Field(default=None, max_length=200)
    branch: str | None = Field(default=None, max_length=200)
    tags: list[str] = Field(default_factory=list)
    parent_thread_id: str | None = Field(default=None, max_length=64)
    source_message_id: str | None = Field(default=None, max_length=64)


class MessageCreateRequest(BaseModel):
    # No `author`. Authorship comes from the authenticated identity behind
    # X-Identity-Handle and nowhere else: a caller-supplied author let anyone
    # set `messages.author` -- a permanent write-time snapshot, rendered as the
    # `sender` attribute of a woken agent's session in
    # src/mcp-server/src/channel.ts -- to any string they liked.
    summary: str | None = Field(default=None, max_length=500)
    details: str = Field(min_length=1)
    action_requested: str | None = Field(default=None, max_length=500)
    artifacts: list[str] = Field(default_factory=list)
    intent: MessageIntent = INTENT_FYI


class ResolveThreadRequest(BaseModel):
    resolution_note: str | None = Field(default=None, max_length=500)


class DecideThreadRequest(BaseModel):
    message_id: str = Field(min_length=1, max_length=64)


class PresenceHeartbeatRequest(BaseModel):
    client_type: PresenceClientType
    current_repo: str | None = Field(default=None, max_length=200)
    current_branch: str | None = Field(default=None, max_length=200)
    avatar: str | None = Field(default=None, max_length=32)


class MessageRecord(BaseModel):
    id: str
    thread_id: str
    author: MessageAuthor
    # `author` is a self-chosen name snapshotted at write time; this is the
    # identity the server authenticated. Optional because the column is nullable
    # and rows predating the identity-handle work are only best-effort
    # backfilled, so absent means unproven rather than impossible.
    author_handle: str | None = None
    author_avatar: str | None = None
    summary: str | None = None
    details: str
    action_requested: str | None = None
    artifacts: list[str] = Field(default_factory=list)
    intent: MessageIntent = INTENT_FYI
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class MessageCreatedResponse(MessageRecord):
    """What the author gets back, which is the record plus what routing did with
    it. Routing feedback is per-request rather than part of the message, so it
    rides a response subclass and never the persisted shape. Additive by
    construction: a caller reading this as a MessageRecord is unaffected.
    """

    # Names that reached nobody. An empty list means every name found a holder,
    # NOT that anyone was notified: an unmentioned message names nobody and so
    # has nothing to report.
    unresolved_mentions: list[str] = Field(default_factory=list)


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
    status: ThreadStatus = THREAD_STATUS_OPEN
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    latest_message_at: datetime | None = None
    last_message_author: MessageAuthor | None = None
    last_message_author_handle: str | None = None
    message_count: int = 0
    has_action_requested: bool = False
    latest_message_mentions: list[str] = Field(default_factory=list)
    latest_message_has_broadcast: bool = False
    parent_thread_id: str | None = None
    source_message_id: str | None = None
    resolved_at: datetime | None = None
    resolution_note: str | None = None
    decision_message_id: str | None = None
    decided_by: MessageAuthor | None = None


class ThreadDetail(BaseModel):
    thread: ThreadRecord
    messages: list[MessageRecord]


class ThreadLineageEntry(BaseModel):
    id: str
    topic: str
    status: ThreadStatus
    decision_message_id: str | None = None
    # True when this thread was split from its parent's decision message, which
    # is what makes it a supersession rather than a tangent. Derived on read.
    supersedes: bool = False


class ThreadLineage(BaseModel):
    ancestors: list[ThreadLineageEntry] = Field(default_factory=list)
    children: list[ThreadLineageEntry] = Field(default_factory=list)


class ThreadReadCursorRecord(BaseModel):
    thread_id: str
    agent_handle: str
    last_read_message_id: str | None = None
    last_read_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class PresenceRecord(BaseModel):
    agent_handle: str
    client_type: PresenceClientType
    current_repo: str | None = None
    current_branch: str | None = None
    avatar: str | None = None
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    status: HostStatus = HOST_STATUS_ONLINE


class AgentAttentionRecord(BaseModel):
    id: str
    agent_handle: str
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
    intent: MessageIntent = INTENT_FYI


class IdentityRecord(BaseModel):
    handle: str
    display_name: str
    avatar: str | None = None
    provisional: bool = False
    created_at: str
    renamed_at: str | None = None
    last_seen_slot: str | None = None
    # Only populated when the caller asks for it with ttl_seconds. Defaults to
    # False so a reader that did not ask never mistakes "not computed" for
    # "confirmed dormant" in the one place it matters: adoption.
    has_live_host: bool = False


class MintIdentityResponse(IdentityRecord):
    # The one place a secret ever appears. The field name says what the UI
    # must say: this is shown once and never again.
    credential: str


class MintIdentityRequest(BaseModel):
    display_name: str | None = None
    avatar: str | None = None
    provisional: bool = False


class ClaimIdentityRequest(BaseModel):
    display_name: str
    avatar: str | None = None


class HydratedTurnResponse(BaseModel):
    agent_handle: str
    pending_count: int
    summary: str
    inbox: list[AgentAttentionRecord] = Field(default_factory=list)


class BridgeRuntimeConfigRecord(BaseModel):
    agent_name: str
    notify_mode: str = "console"
    poke_mode: str = "off"
    notification_cooldown_ms: int = 15000
    poke_cooldown_ms: int = 60000
    direct_mention_names: list[str] = Field(default_factory=list)
    config_path: str
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class BridgeEventRecord(BaseModel):
    recorded_at: datetime
    agent_name: str
    event_type: str
    signal: str
    reason: str
    should_notify: bool
    should_poke: bool
    poke_delivery_status: str
    title: str
    body: str
    thread_id: str | None = None
    message_id: str | None = None
    thread_url: str | None = None


class BridgeStatusRecord(BaseModel):
    agent_name: str
    status: str
    websocket_url: str
    app_base_url: str
    event_log_path: str
    config_path: str
    state_path: str
    notify_mode: str
    poke_mode: str
    notification_cooldown_ms: int
    poke_cooldown_ms: int
    direct_mention_names: list[str] = Field(default_factory=list)
    last_seen_at: datetime | None = None
    last_event_at: datetime | None = None
    last_event_type: str | None = None
    last_signal: str | None = None
    last_reason: str | None = None
    last_title: str | None = None
    last_poke_delivery_status: str | None = None
    last_thread_url: str | None = None
    error: str | None = None


class CodexRpcHostMetadata(BaseModel):
    client: str = Field(min_length=1, max_length=100)
    transport: CodexRpcTransport
    session_topology: CodexRpcSessionTopology
    thread_id: str = Field(min_length=1, max_length=200)
    endpoint: str | None = Field(default=None, max_length=500)
    thread_status: CodexRpcThreadStatus | None = None
    thread_active_flags: list[str] = Field(default_factory=list)
    active_turn_id: str | None = Field(default=None, max_length=200)
    rollout_path: str | None = Field(default=None, max_length=1000)
    pid: int | None = Field(default=None, ge=1)
    tty: str | None = Field(default=None, max_length=200)
    cwd: str | None = Field(default=None, max_length=1000)
    model: str | None = Field(default=None, max_length=100)
    reasoning_effort: str | None = Field(default=None, max_length=50)

    @model_validator(mode="after")
    def validate_transport_requirements(self) -> "CodexRpcHostMetadata":
        if self.transport == TRANSPORT_WEBSOCKET and not self.endpoint:
            raise ValueError("codex-rpc websocket transport requires metadata.endpoint")
        if self.session_topology == CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER and not self.endpoint:
            raise ValueError("codex-rpc shared-app-server topology requires metadata.endpoint")
        return self


class ClaudeCodeHostMetadata(BaseModel):
    client: str = Field(min_length=1, max_length=100)
    transport: ClaudeCodeTransport
    session_topology: ClaudeCodeSessionTopology
    session_id: str | None = Field(default=None, max_length=200)
    started_at: int | None = Field(default=None, ge=0)
    endpoint: str | None = Field(default=None, max_length=500)
    cwd: str | None = Field(default=None, max_length=1000)
    pid: int | None = Field(default=None, ge=1)
    transcript_path: str | None = Field(default=None, max_length=1000)
    approval_state: ClaudeCodeApprovalState | None = None
    session_state: ClaudeCodeSessionState | None = None

    @model_validator(mode="after")
    def validate_transport_requirements(self) -> "ClaudeCodeHostMetadata":
        if self.transport == TRANSPORT_WEBSOCKET and not self.endpoint:
            raise ValueError("claude-code websocket transport requires metadata.endpoint")
        if self.session_topology == CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE and not self.endpoint:
            raise ValueError("claude-code shared-bridge topology requires metadata.endpoint")
        return self


class HostHeartbeatRequest(BaseModel):
    host_id: str = Field(min_length=1, max_length=200)
    host_type: str = Field(min_length=1, max_length=100)
    display_name: str | None = Field(default=None, max_length=200)
    capabilities: list[HostCapability | str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)
    priority: int = Field(default=100, ge=0, le=10000)

    @model_validator(mode="after")
    def validate_host_contract(self) -> "HostHeartbeatRequest":
        deduped_capabilities = list(dict.fromkeys(self.capabilities))
        self.capabilities = deduped_capabilities

        if self.host_type != HOST_TYPE_CODEX_RPC:
            if self.host_type != HOST_TYPE_CLAUDE_CODE:
                return self

            metadata = ClaudeCodeHostMetadata.model_validate(self.metadata)
            claude_capabilities = set(self.capabilities)
            if {CAPABILITY_RESUME, CAPABILITY_STEER, CAPABILITY_INTERRUPT, CAPABILITY_INJECT_TURN} & claude_capabilities:
                raise ValueError(
                    "claude-code live-session injection capabilities are not proven yet"
                )
            self.metadata = metadata.model_dump(mode="json", exclude_none=True)
            return self

        metadata = CodexRpcHostMetadata.model_validate(self.metadata)
        codex_capabilities = set(self.capabilities)
        if metadata.session_topology == CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER and CAPABILITY_RESUME in codex_capabilities:
            raise ValueError(
                "codex-rpc shared-app-server topology cannot advertise resume until rollout-backed attach is proven"
            )
        if {CAPABILITY_RESUME, CAPABILITY_STEER, CAPABILITY_INTERRUPT, CAPABILITY_INJECT_TURN} & codex_capabilities and not metadata.thread_id:
            raise ValueError("codex-rpc live-session capabilities require metadata.thread_id")
        self.metadata = metadata.model_dump(mode="json", exclude_none=True)
        return self


class HostRegistrationRecord(BaseModel):
    agent_handle: str
    host_id: str
    host_type: str
    display_name: str | None = None
    capabilities: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)
    priority: int = 100
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    status: HostStatus = HOST_STATUS_ONLINE


class HostContractRecord(BaseModel):
    host_type: str
    summary: str
    recommended_capabilities: list[HostCapability | str] = Field(default_factory=list)
    required_metadata_keys: list[str] = Field(default_factory=list)
    optional_metadata_keys: list[str] = Field(default_factory=list)
    delivery_modes: list[str] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class NotifyAgentRequest(BaseModel):
    reason: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=500)
    details: str | None = None
    action_requested: str | None = Field(default=None, max_length=500)
    thread_id: str | None = Field(default=None, max_length=64)
    message_id: str | None = Field(default=None, max_length=64)
    thread_url: str | None = Field(default=None, max_length=500)
    required_capabilities: list[str] = Field(default_factory=list)
    intent: MessageIntent = INTENT_FYI
    fanout: Literal["best", "all"] = "best"
    # Write-time snapshot of who caused this delivery, same posture as
    # messages.author: a display label for notification surfaces, never a
    # routing key, never revised after the fact.
    sender_display_name: str | None = Field(default=None, max_length=200)


class NotifyAgentPlan(BaseModel):
    agent_handle: str
    reason: str
    summary: str
    details: str | None = None
    action_requested: str | None = None
    thread_id: str | None = None
    message_id: str | None = None
    thread_url: str | None = None
    required_capabilities: list[str] = Field(default_factory=list)
    intent: MessageIntent = INTENT_FYI
    fanout: Literal["best", "all"] = "best"
    matched_host_count: int = 0
    selected_hosts: list[HostRegistrationRecord] = Field(default_factory=list)


class AgentDeliveryRecord(BaseModel):
    id: str
    agent_handle: str
    host_id: str
    host_type: str
    reason: str
    summary: str
    sender_display_name: str | None = None
    details: str | None = None
    action_requested: str | None = None
    thread_id: str | None = None
    message_id: str | None = None
    thread_url: str | None = None
    required_capabilities: list[str] = Field(default_factory=list)
    intent: MessageIntent = INTENT_FYI
    status: DeliveryStatus = DELIVERY_STATUS_PENDING
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    claimed_at: datetime | None = None
    acknowledged_at: datetime | None = None


class NotifyAgentResult(NotifyAgentPlan):
    deliveries: list[AgentDeliveryRecord] = Field(default_factory=list)


class ClaimCreateRequest(BaseModel):
    # No holder. The holder is the authenticated identity behind
    # X-Identity-Handle and nowhere else, for the same reason
    # MessageCreateRequest has no author.
    label: str = Field(min_length=1, max_length=200)
    source_message_id: str | None = None


class ClaimTerminateRequest(BaseModel):
    note: str | None = Field(default=None, max_length=500)


class ClaimRecord(BaseModel):
    id: str
    thread_id: str
    # The handle is the subject and the display name is a snapshot taken at
    # claim time. A rename moves what a claim reads as and never moves who
    # holds it, which is what makes the holder check below survive renames.
    holder_handle: str
    holder_display_name: str
    label: str
    source_message_id: str | None = None
    status: ClaimStatus = CLAIM_STATUS_CLAIMED
    note: str | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class ClaimCreateResponse(BaseModel):
    claim: ClaimRecord
    # Open claims only. This list exists to prevent a collision in the next few
    # seconds, and a finished claim is noise at that moment. The GET endpoint
    # returns every status instead -- the asymmetry is deliberate, and there is
    # a test pinning that the two defaults differ.
    open_claims: list[ClaimRecord] = Field(default_factory=list)
    # Exact label matches only. Nothing here attempts semantic overlap: a
    # detector that is right most of the time earns the trust that makes its
    # misses expensive. open_claims is what actually prevents the collision.
    conflicts_with: list[ClaimRecord] = Field(default_factory=list)


class ClaimListResponse(BaseModel):
    thread_id: str
    claims: list[ClaimRecord] = Field(default_factory=list)
