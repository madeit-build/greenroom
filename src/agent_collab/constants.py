HOST_TYPE_BROWSER = "browser"
HOST_TYPE_MCP_STDIO = "mcp-stdio"
HOST_TYPE_CODEX_RPC = "codex-rpc"
HOST_TYPE_CLAUDE_CODE = "claude-code"
HOST_TYPE_TERMINAL = "terminal"

PRESENCE_CLIENT_TYPE_MCP = "mcp"
PRESENCE_CLIENT_TYPE_BROWSER = "browser"

CAPABILITY_NOTIFY = "notify"
CAPABILITY_CLAIM = "claim"
CAPABILITY_ACKNOWLEDGE = "acknowledge"
CAPABILITY_STEER = "steer"
CAPABILITY_RESUME = "resume"
CAPABILITY_INTERRUPT = "interrupt"
CAPABILITY_INJECT_TURN = "inject_turn"
CAPABILITY_OPEN_THREAD_URL = "open_thread_url"

CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI = "sealed-local-tui"
CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER = "shared-app-server"
TRANSPORT_IN_PROCESS = "in_process"
TRANSPORT_STDIO = "stdio"
TRANSPORT_WEBSOCKET = "websocket"

CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI = "sealed-local-cli"
CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE = "shared-bridge"
TRANSPORT_IPC = "ipc"

STATE_UNKNOWN = "unknown"
STATE_IDLE = "idle"
STATE_ACTIVE = "active"
STATE_WAITING_ON_APPROVAL = "waitingOnApproval"

THREAD_STATUS_OPEN = "open"
THREAD_STATUS_RESOLVED = "resolved"

HOST_STATUS_ONLINE = "online"
HOST_STATUS_OFFLINE = "offline"

DELIVERY_STATUS_PENDING = "pending"
DELIVERY_STATUS_CLAIMED = "claimed"
DELIVERY_STATUS_ACKNOWLEDGED = "acknowledged"

# A work claim is advisory and has no lease, unlike DELIVERY_STATUS_* above:
# a delivery is claimed for exclusive execution, so a dead claimant must have
# its claim expire or the notification is swallowed. A work claim excludes
# nobody, so there is no resource to strand and nothing to expire.
CLAIM_STATUS_CLAIMED = "claimed"
CLAIM_STATUS_DONE = "done"
CLAIM_STATUS_RELEASED = "released"

ATTENTION_REASON_TARGETED_MENTION = "targeted-mention"
ATTENTION_REASON_BROADCAST_MENTION = "broadcast-mention"

DELIVERY_MODE_BANNER = "banner"
DELIVERY_MODE_DEEP_LINK = "deep-link"
DELIVERY_MODE_QUEUE_READ = "queue-read"
DELIVERY_MODE_MCP_NOTIFICATION = "mcp-notification"
DELIVERY_MODE_TURN_START = "turn-start"
DELIVERY_MODE_TURN_STEER = "turn-steer"
DELIVERY_MODE_TURN_INTERRUPT = "turn-interrupt"
DELIVERY_MODE_EXTERNAL_BRIDGE_FUTURE = "external-bridge-future"
