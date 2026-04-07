export const HOST_TYPE_BROWSER = "browser";
export const HOST_TYPE_CODEX_RPC = "codex-rpc";
export const HOST_TYPE_CLAUDE_CODE = "claude-code";
export const HOST_TYPE_TERMINAL = "terminal";

export const PRESENCE_CLIENT_TYPE_MCP = "mcp";
export const PRESENCE_CLIENT_TYPE_BROWSER = "browser";

export const CAPABILITY_NOTIFY = "notify";
export const CAPABILITY_CLAIM = "claim";
export const CAPABILITY_ACKNOWLEDGE = "acknowledge";
export const CAPABILITY_INJECT_TURN = "inject_turn";
export const CAPABILITY_OPEN_THREAD_URL = "open_thread_url";
export const CAPABILITY_STEER = "steer";
export const CAPABILITY_INTERRUPT = "interrupt";
export const CAPABILITY_RESUME = "resume";

export const CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER = "shared-app-server";
export const CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI = "sealed-local-tui";
export const TRANSPORT_IN_PROCESS = "in_process";
export const TRANSPORT_STDIO = "stdio";
export const TRANSPORT_WEBSOCKET = "websocket";
export const CODEX_RPC_TRANSPORT_IN_PROCESS = TRANSPORT_IN_PROCESS;
export const CODEX_RPC_TRANSPORT_STDIO = TRANSPORT_STDIO;
export const CODEX_RPC_TRANSPORT_WEBSOCKET = TRANSPORT_WEBSOCKET;

export const CLAUDE_CODE_CLIENT = HOST_TYPE_CLAUDE_CODE;
export const CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI = "sealed-local-cli";
export const CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE = "shared-bridge";
export const TRANSPORT_IPC = "ipc";
export const CLAUDE_CODE_TRANSPORT_IPC = TRANSPORT_IPC;
export const CLAUDE_CODE_TRANSPORT_STDIO = TRANSPORT_STDIO;
export const CLAUDE_CODE_TRANSPORT_WEBSOCKET = TRANSPORT_WEBSOCKET;

export const STATE_UNKNOWN = "unknown";
export const STATE_IDLE = "idle";
export const STATE_ACTIVE = "active";
export const STATE_WAITING_ON_APPROVAL = "waitingOnApproval";

export const THREAD_STATUS_OPEN = "open";
export const THREAD_STATUS_RESOLVED = "resolved";
export const THREAD_STATUS_VALUES = [THREAD_STATUS_OPEN, THREAD_STATUS_RESOLVED] as const;

export const HOST_STATUS_ONLINE = "online";
export const HOST_STATUS_OFFLINE = "offline";

export const DELIVERY_STATUS_PENDING = "pending";
export const DELIVERY_STATUS_CLAIMED = "claimed";
export const DELIVERY_STATUS_ACKNOWLEDGED = "acknowledged";
export const DELIVERY_STATUS_VALUES = [
  DELIVERY_STATUS_PENDING,
  DELIVERY_STATUS_CLAIMED,
  DELIVERY_STATUS_ACKNOWLEDGED
] as const;

export const ATTENTION_REASON_TARGETED_MENTION = "targeted-mention";
export const ATTENTION_REASON_BROADCAST_MENTION = "broadcast-mention";

export const DELIVERY_MODE_START = "start";
export const DELIVERY_MODE_STEER = "steer";

export const HEARTBEAT_MODE_ONCE = "once";
export const HEARTBEAT_MODE_STARTUP = "startup";
export const HEARTBEAT_MODE_HEARTBEAT = "heartbeat";
export const HEARTBEAT_MODE_METADATA_RELOAD = "metadata_reload";

export const DELIVERY_MODE_QUEUE_READ = "queue-read";
export const DELIVERY_MODE_MCP_NOTIFICATION = "mcp-notification";
