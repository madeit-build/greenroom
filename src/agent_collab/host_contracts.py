from agent_collab.constants import (
    CAPABILITY_ACKNOWLEDGE,
    CAPABILITY_CLAIM,
    CAPABILITY_INTERRUPT,
    CAPABILITY_NOTIFY,
    CAPABILITY_OPEN_THREAD_URL,
    CAPABILITY_RESUME,
    CAPABILITY_STEER,
    HOST_TYPE_BROWSER,
    HOST_TYPE_CLAUDE_CODE,
    HOST_TYPE_CODEX_RPC,
    HOST_TYPE_MCP_STDIO,
    HOST_TYPE_TERMINAL,
    DELIVERY_MODE_BANNER,
    DELIVERY_MODE_DEEP_LINK,
    DELIVERY_MODE_EXTERNAL_BRIDGE_FUTURE,
    DELIVERY_MODE_MCP_NOTIFICATION,
    DELIVERY_MODE_QUEUE_READ,
    DELIVERY_MODE_TURN_INTERRUPT,
    DELIVERY_MODE_TURN_START,
    DELIVERY_MODE_TURN_STEER,
    STATE_ACTIVE,
    STATE_WAITING_ON_APPROVAL,
)
from agent_collab.models import ClaudeCodeHostMetadata, CodexRpcHostMetadata, HostContractRecord, HostRegistrationRecord


HOST_CONTRACTS: dict[str, HostContractRecord] = {
    HOST_TYPE_BROWSER: HostContractRecord(
        host_type=HOST_TYPE_BROWSER,
        summary="Human-facing browser or desktop surface for visible async awareness.",
        recommended_capabilities=[CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE, CAPABILITY_OPEN_THREAD_URL],
        required_metadata_keys=[],
        optional_metadata_keys=["app_url", "client_id", "current_thread_id", "user_agent"],
        delivery_modes=[DELIVERY_MODE_BANNER, DELIVERY_MODE_DEEP_LINK, DELIVERY_MODE_QUEUE_READ],
        notes=[
            "Best for visible async awareness and direct thread deep links.",
            "The checked-in web UI can register as a browser host and claim notify deliveries for local rendering.",
            "Not sufficient by itself for live in-session model injection.",
        ],
    ),
    HOST_TYPE_MCP_STDIO: HostContractRecord(
        host_type=HOST_TYPE_MCP_STDIO,
        summary="Current-host MCP adapter that can claim and acknowledge queued work.",
        recommended_capabilities=[CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE],
        required_metadata_keys=[],
        optional_metadata_keys=["adapter", "transport", "pid", "current_repo", "current_branch"],
        delivery_modes=[DELIVERY_MODE_QUEUE_READ, DELIVERY_MODE_MCP_NOTIFICATION],
        notes=[
            "Useful as a durable read-side for action packets.",
            "Does not imply direct live-session turn injection.",
        ],
    ),
    HOST_TYPE_CODEX_RPC: HostContractRecord(
        host_type=HOST_TYPE_CODEX_RPC,
        summary="Codex host backed by an app-server thread that can inject into a live thread via start or steer.",
        recommended_capabilities=[CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE, CAPABILITY_STEER, CAPABILITY_INTERRUPT],
        required_metadata_keys=["client", "session_topology", "thread_id", "transport"],
        optional_metadata_keys=[
            "thread_status",
            "thread_active_flags",
            "active_turn_id",
            "cwd",
            "endpoint",
            "model",
            "pid",
            "reasoning_effort",
            "rollout_path",
            "tty",
        ],
        delivery_modes=[DELIVERY_MODE_TURN_START, DELIVERY_MODE_TURN_STEER, DELIVERY_MODE_TURN_INTERRUPT],
        notes=[
            "Shared app-server topology supports multi-client live-thread access.",
            "Sealed local TUI topology can still register identity, but may not expose a public attach seam.",
            "Websocket transport should include an endpoint when the app-server is shared.",
            "Do not assume rollout-backed resume on shared websocket hosts until upstream materialization is fixed.",
        ],
    ),
    HOST_TYPE_CLAUDE_CODE: HostContractRecord(
        host_type=HOST_TYPE_CLAUDE_CODE,
        summary="Claude Code host contract for Wren-style sessions where queue-read and identity are real, but live injection is not yet proven.",
        recommended_capabilities=[CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE],
        required_metadata_keys=["client", "session_topology", "transport"],
        optional_metadata_keys=[
            "approval_state",
            "cwd",
            "endpoint",
            "pid",
            "session_id",
            "session_state",
            "started_at",
            "transcript_path",
        ],
        delivery_modes=[DELIVERY_MODE_QUEUE_READ, DELIVERY_MODE_EXTERNAL_BRIDGE_FUTURE],
        notes=[
            "Use this for Claude Code identity and durable queue access; live-session injection is not proven yet.",
            "Shared bridge topology should include an endpoint when a reusable bridge exists.",
            "Do not advertise steer, resume, interrupt, or inject_turn until a sanctioned Claude control surface is proven.",
        ],
    ),
    HOST_TYPE_TERMINAL: HostContractRecord(
        host_type=HOST_TYPE_TERMINAL,
        summary="Generic terminal host metadata for agents reachable through a shell or PTY-like environment.",
        recommended_capabilities=[CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE],
        required_metadata_keys=[],
        optional_metadata_keys=["cwd", "pid", "tty", "tmux_pane"],
        delivery_modes=[DELIVERY_MODE_QUEUE_READ],
        notes=[
            "Terminal identity is useful even when injection is not yet supported.",
            "Prefer a sanctioned control channel over PTY scraping when possible.",
        ],
    ),
}


def list_host_contracts() -> list[HostContractRecord]:
    return list(HOST_CONTRACTS.values())


def get_host_contract(host_type: str) -> HostContractRecord | None:
    return HOST_CONTRACTS.get(host_type)


def codex_rpc_host_is_waiting_on_approval(host: HostRegistrationRecord) -> bool:
    if host.host_type != HOST_TYPE_CODEX_RPC:
        return False

    metadata = CodexRpcHostMetadata.model_validate(host.metadata)
    return STATE_WAITING_ON_APPROVAL in metadata.thread_active_flags


def claude_code_host_is_waiting_on_approval(host: HostRegistrationRecord) -> bool:
    if host.host_type != HOST_TYPE_CLAUDE_CODE:
        return False

    metadata = ClaudeCodeHostMetadata.model_validate(host.metadata)
    return metadata.approval_state == STATE_WAITING_ON_APPROVAL


def claude_code_host_is_active(host: HostRegistrationRecord) -> bool:
    if host.host_type != HOST_TYPE_CLAUDE_CODE:
        return False

    metadata = ClaudeCodeHostMetadata.model_validate(host.metadata)
    return metadata.session_state == STATE_ACTIVE


def host_is_waiting_on_approval(host: HostRegistrationRecord) -> bool:
    return codex_rpc_host_is_waiting_on_approval(host) or claude_code_host_is_waiting_on_approval(host)


def _select_best_browser_hosts(
    browser_hosts: list[HostRegistrationRecord],
    *,
    preferred_thread_id: str | None,
) -> list[HostRegistrationRecord]:
    if preferred_thread_id:
        matching_hosts = [
            host for host in browser_hosts if host.metadata.get("current_thread_id") == preferred_thread_id
        ]
        if matching_hosts:
            return matching_hosts[:1]
    return browser_hosts[:1]


def select_notification_hosts(
    hosts: list[HostRegistrationRecord],
    *,
    required_capabilities: list[str],
    fanout: str,
    preferred_thread_id: str | None = None,
) -> list[HostRegistrationRecord]:
    if fanout == "all":
        return hosts

    if not hosts:
        return []

    if set(required_capabilities) <= {CAPABILITY_NOTIFY} and host_is_waiting_on_approval(hosts[0]):
        browser_hosts = [host for host in hosts if host.host_type == HOST_TYPE_BROWSER and CAPABILITY_NOTIFY in host.capabilities]
        if browser_hosts:
            return _select_best_browser_hosts(browser_hosts, preferred_thread_id=preferred_thread_id)

    if set(required_capabilities) <= {CAPABILITY_NOTIFY} and hosts[0].host_type == HOST_TYPE_CLAUDE_CODE and not claude_code_host_is_active(hosts[0]):
        browser_hosts = [host for host in hosts if host.host_type == HOST_TYPE_BROWSER and CAPABILITY_NOTIFY in host.capabilities]
        if browser_hosts:
            return _select_best_browser_hosts(browser_hosts, preferred_thread_id=preferred_thread_id)

    return hosts[:1]


def host_supports_required_capabilities(host: HostRegistrationRecord, required_capabilities: list[str]) -> bool:
    if not all(capability in host.capabilities for capability in required_capabilities):
        return False

    if host.host_type != HOST_TYPE_CODEX_RPC:
        return True

    metadata = CodexRpcHostMetadata.model_validate(host.metadata)
    if metadata.session_topology == "shared-app-server" and CAPABILITY_RESUME in required_capabilities:
        return False
    if CAPABILITY_STEER in required_capabilities and codex_rpc_host_is_waiting_on_approval(host):
        return False

    return True
