from agent_collab.models import ClaudeCodeHostMetadata, CodexRpcHostMetadata, HostContractRecord, HostRegistrationRecord


HOST_CONTRACTS: dict[str, HostContractRecord] = {
    "browser": HostContractRecord(
        host_type="browser",
        summary="Human-facing browser or desktop surface for visible async awareness.",
        recommended_capabilities=["notify", "open_thread_url"],
        required_metadata_keys=[],
        optional_metadata_keys=["app_url", "client_id"],
        delivery_modes=["banner", "deep-link"],
        notes=[
            "Best for visible async awareness and direct thread deep links.",
            "Not sufficient by itself for live in-session model injection.",
        ],
    ),
    "mcp-stdio": HostContractRecord(
        host_type="mcp-stdio",
        summary="Current-host MCP adapter that can claim and acknowledge queued work.",
        recommended_capabilities=["notify", "claim", "acknowledge"],
        required_metadata_keys=[],
        optional_metadata_keys=["adapter", "transport", "pid", "current_repo", "current_branch"],
        delivery_modes=["queue-read", "mcp-notification"],
        notes=[
            "Useful as a durable read-side for action packets.",
            "Does not imply direct live-session turn injection.",
        ],
    ),
    "codex-rpc": HostContractRecord(
        host_type="codex-rpc",
        summary="Codex host backed by an app-server thread that can inject into a live thread via start or steer.",
        recommended_capabilities=["notify", "claim", "acknowledge", "steer", "interrupt"],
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
        delivery_modes=["turn-start", "turn-steer", "turn-interrupt"],
        notes=[
            "Shared app-server topology supports multi-client live-thread access.",
            "Sealed local TUI topology can still register identity, but may not expose a public attach seam.",
            "Websocket transport should include an endpoint when the app-server is shared.",
            "Do not assume rollout-backed resume on shared websocket hosts until upstream materialization is fixed.",
        ],
    ),
    "claude-code": HostContractRecord(
        host_type="claude-code",
        summary="Claude Code host contract for Wren-style sessions where queue-read and identity are real, but live injection is not yet proven.",
        recommended_capabilities=["notify", "claim", "acknowledge"],
        required_metadata_keys=["client", "session_topology", "transport"],
        optional_metadata_keys=[
            "approval_state",
            "cwd",
            "endpoint",
            "pid",
            "session_id",
            "session_state",
            "transcript_path",
        ],
        delivery_modes=["queue-read", "external-bridge-future"],
        notes=[
            "Use this for Claude Code identity and durable queue access; live-session injection is not proven yet.",
            "Shared bridge topology should include an endpoint when a reusable bridge exists.",
            "Do not advertise steer, resume, interrupt, or inject_turn until a sanctioned Claude control surface is proven.",
        ],
    ),
    "terminal": HostContractRecord(
        host_type="terminal",
        summary="Generic terminal host metadata for agents reachable through a shell or PTY-like environment.",
        recommended_capabilities=["notify", "claim", "acknowledge"],
        required_metadata_keys=[],
        optional_metadata_keys=["cwd", "pid", "tty", "tmux_pane"],
        delivery_modes=["queue-read"],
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
    if host.host_type != "codex-rpc":
        return False

    metadata = CodexRpcHostMetadata.model_validate(host.metadata)
    return "waitingOnApproval" in metadata.thread_active_flags


def claude_code_host_is_waiting_on_approval(host: HostRegistrationRecord) -> bool:
    if host.host_type != "claude-code":
        return False

    metadata = ClaudeCodeHostMetadata.model_validate(host.metadata)
    return metadata.approval_state == "waitingOnApproval"


def claude_code_host_is_active(host: HostRegistrationRecord) -> bool:
    if host.host_type != "claude-code":
        return False

    metadata = ClaudeCodeHostMetadata.model_validate(host.metadata)
    return metadata.session_state == "active"


def host_is_waiting_on_approval(host: HostRegistrationRecord) -> bool:
    return codex_rpc_host_is_waiting_on_approval(host) or claude_code_host_is_waiting_on_approval(host)


def select_notification_hosts(
    hosts: list[HostRegistrationRecord],
    *,
    required_capabilities: list[str],
    fanout: str,
) -> list[HostRegistrationRecord]:
    if fanout == "all":
        return hosts

    if not hosts:
        return []

    if set(required_capabilities) <= {"notify"} and host_is_waiting_on_approval(hosts[0]):
        browser_hosts = [host for host in hosts if host.host_type == "browser" and "notify" in host.capabilities]
        if browser_hosts:
            return browser_hosts[:1]

    if set(required_capabilities) <= {"notify"} and hosts[0].host_type == "claude-code" and not claude_code_host_is_active(hosts[0]):
        browser_hosts = [host for host in hosts if host.host_type == "browser" and "notify" in host.capabilities]
        if browser_hosts:
            return browser_hosts[:1]

    return hosts[:1]


def host_supports_required_capabilities(host: HostRegistrationRecord, required_capabilities: list[str]) -> bool:
    if not all(capability in host.capabilities for capability in required_capabilities):
        return False

    if host.host_type != "codex-rpc":
        return True

    metadata = CodexRpcHostMetadata.model_validate(host.metadata)
    if metadata.session_topology == "shared-app-server" and "resume" in required_capabilities:
        return False
    if "steer" in required_capabilities and codex_rpc_host_is_waiting_on_approval(host):
        return False

    return True
