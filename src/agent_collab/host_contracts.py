from agent_collab.models import HostContractRecord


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
        summary="Codex host backed by an app-server thread that can start or steer live work and may support rollout-backed resume.",
        recommended_capabilities=["notify", "claim", "acknowledge", "steer", "interrupt"],
        required_metadata_keys=["client", "session_topology", "thread_id", "transport"],
        optional_metadata_keys=[
            "active_turn_id",
            "cwd",
            "endpoint",
            "model",
            "pid",
            "rollout_materialized",
            "reasoning_effort",
            "rollout_path",
            "thread_status",
            "tty",
        ],
        delivery_modes=["turn-start", "turn-steer", "turn-interrupt"],
        notes=[
            "Shared app-server topology supports multi-client live-thread access for turn/start and turn/steer.",
            "Sealed local TUI topology can still register identity, but may not expose a public attach seam.",
            "Do not advertise resume unless rollout-backed attach has been verified for that host topology.",
            "Websocket transport should include an endpoint when the app-server is shared.",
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
