import {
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
  DELIVERY_STATUS_ACKNOWLEDGED,
  DELIVERY_STATUS_CLAIMED,
  DELIVERY_STATUS_PENDING,
  HOST_STATUS_OFFLINE,
  HOST_STATUS_ONLINE,
  CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI,
  CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE,
  CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI,
  CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER,
  PRESENCE_CLIENT_TYPE_BROWSER,
  PRESENCE_CLIENT_TYPE_MCP,
  THREAD_STATUS_OPEN,
  THREAD_STATUS_RESOLVED,
  STATE_ACTIVE,
  STATE_IDLE,
  STATE_UNKNOWN,
  STATE_WAITING_ON_APPROVAL,
  TRANSPORT_IN_PROCESS,
  TRANSPORT_IPC,
  TRANSPORT_STDIO,
  TRANSPORT_WEBSOCKET,
} from "./constants.js";

export type ThreadStatus = typeof THREAD_STATUS_OPEN | typeof THREAD_STATUS_RESOLVED;

export type ThreadRecord = {
  id: string;
  topic: string;
  summary: string;
  created_by: string;
  repo: string | null;
  branch: string | null;
  tags: string[];
  status: ThreadStatus;
  created_at: string;
  updated_at: string;
  latest_message_at: string | null;
  message_count: number;
  resolved_at: string | null;
  resolution_note: string | null;
};

export type MessageRecord = {
  id: string;
  thread_id: string;
  author: string;
  // The identity the server authenticated, as opposed to `author`, which is the
  // self-chosen name snapshotted at write time. Optional: messages written
  // before handles were recorded do not carry one.
  author_handle?: string | null;
  author_avatar: string | null;
  summary: string;
  details: string;
  action_requested: string | null;
  artifacts: string[];
  created_at: string;
};

// What POSTing a message returns: the record, plus what routing did with it.
// Per-request feedback, so it is a response shape rather than part of the
// message. An empty list means every name found a holder, not that anyone was
// notified - a message naming nobody has nothing to report.
export type MessageCreatedResponse = MessageRecord & {
  unresolved_mentions?: string[];
};

export type ThreadMessagesAfterResponse = {
  thread_id: string;
  after: string | null;
  messages: MessageRecord[];
};

export type ThreadReadCursorRecord = {
  thread_id: string;
  agent_handle: string;
  last_read_message_id: string | null;
  last_read_at: string;
};

export type ThreadDetail = {
  thread: ThreadRecord;
  messages: MessageRecord[];
};

export type PresenceRecord = {
  agent_handle: string;
  client_type: typeof PRESENCE_CLIENT_TYPE_MCP | typeof PRESENCE_CLIENT_TYPE_BROWSER;
  current_repo: string | null;
  current_branch: string | null;
  avatar: string | null;
  last_seen_at: string;
  status: typeof HOST_STATUS_ONLINE | typeof HOST_STATUS_OFFLINE;
};

export type AgentAttentionRecord = {
  id: string;
  agent_handle: string;
  thread_id: string;
  message_id: string;
  reason: typeof ATTENTION_REASON_TARGETED_MENTION | typeof ATTENTION_REASON_BROADCAST_MENTION;
  created_at: string;
  acknowledged_at: string | null;
  cleared_at: string | null;
  thread_topic: string;
  thread_status: ThreadStatus;
  thread_updated_at: string;
  message_author: string;
  message_summary: string | null;
  message_details: string;
  message_action_requested: string | null;
};

export type HydratedTurnResponse = {
  agent_handle: string;
  pending_count: number;
  summary: string;
  inbox: AgentAttentionRecord[];
};

export type HostCapability =
  | typeof CAPABILITY_ACKNOWLEDGE
  | typeof CAPABILITY_CLAIM
  | typeof CAPABILITY_INJECT_TURN
  | typeof CAPABILITY_INTERRUPT
  | typeof CAPABILITY_NOTIFY
  | typeof CAPABILITY_OPEN_THREAD_URL
  | typeof CAPABILITY_RESUME
  | typeof CAPABILITY_STEER;

export type CodexRpcTransport =
  | typeof TRANSPORT_IN_PROCESS
  | typeof TRANSPORT_STDIO
  | typeof TRANSPORT_WEBSOCKET;

export type CodexRpcSessionTopology =
  | typeof CODEX_RPC_SESSION_TOPOLOGY_SEALED_LOCAL_TUI
  | typeof CODEX_RPC_SESSION_TOPOLOGY_SHARED_APP_SERVER;

export type CodexRpcThreadStatus = typeof STATE_UNKNOWN | typeof STATE_IDLE | typeof STATE_ACTIVE;

export type CodexRpcHostMetadata = {
  client: string;
  transport: CodexRpcTransport;
  session_topology: CodexRpcSessionTopology;
  thread_id: string;
  endpoint?: string;
  thread_status?: CodexRpcThreadStatus;
  thread_active_flags?: string[];
  active_turn_id?: string;
  rollout_path?: string;
  pid?: number;
  tty?: string;
  cwd?: string;
  model?: string;
  reasoning_effort?: string;
};

export type ClaudeCodeTransport =
  | typeof TRANSPORT_IPC
  | typeof TRANSPORT_STDIO
  | typeof TRANSPORT_WEBSOCKET;

export type ClaudeCodeSessionTopology =
  | typeof CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI
  | typeof CLAUDE_CODE_SESSION_TOPOLOGY_SHARED_BRIDGE;

export type ClaudeCodeApprovalState = typeof STATE_UNKNOWN | typeof STATE_IDLE | typeof STATE_WAITING_ON_APPROVAL;
export type ClaudeCodeSessionState = typeof STATE_UNKNOWN | typeof STATE_IDLE | typeof STATE_ACTIVE;

export type ClaudeCodeHostMetadata = {
  client: string;
  transport: ClaudeCodeTransport;
  session_topology: ClaudeCodeSessionTopology;
  session_id?: string;
  started_at?: number;
  endpoint?: string;
  cwd?: string;
  pid?: number;
  transcript_path?: string;
  approval_state?: ClaudeCodeApprovalState;
  session_state?: ClaudeCodeSessionState;
};

export type HostRegistrationRecord = {
  agent_handle: string;
  host_id: string;
  host_type: string;
  display_name: string | null;
  capabilities: string[];
  metadata: Record<string, unknown>;
  priority: number;
  last_seen_at: string;
  status: typeof HOST_STATUS_ONLINE | typeof HOST_STATUS_OFFLINE;
};

export type HostContractRecord = {
  host_type: string;
  summary: string;
  recommended_capabilities: string[];
  required_metadata_keys: string[];
  optional_metadata_keys: string[];
  delivery_modes: string[];
  notes: string[];
};

export type NotifyAgentPlan = {
  agent_handle: string;
  reason: string;
  summary: string;
  details: string | null;
  action_requested: string | null;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
  required_capabilities: string[];
  fanout: "best" | "all";
  matched_host_count: number;
  selected_hosts: HostRegistrationRecord[];
};

export type AgentDeliveryRecord = {
  id: string;
  agent_handle: string;
  host_id: string;
  host_type: string;
  reason: string;
  summary: string;
  details: string | null;
  action_requested: string | null;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
  required_capabilities: string[];
  status:
    | typeof DELIVERY_STATUS_PENDING
    | typeof DELIVERY_STATUS_CLAIMED
    | typeof DELIVERY_STATUS_ACKNOWLEDGED;
  created_at: string;
  claimed_at: string | null;
  acknowledged_at: string | null;
  intent: "fyi" | "question" | "answer" | "handoff";
};

export type NotifyAgentResult = NotifyAgentPlan & {
  deliveries: AgentDeliveryRecord[];
};

export type DeliveryActionPacket = {
  agentName: string;
  hostId: string;
  delivery: AgentDeliveryRecord;
  thread: ThreadDetail | null;
  message: MessageRecord | null;
};

export type ClaimRecord = {
  id: string;
  thread_id: string;
  /** The identity the server authenticated. holder_display_name is a snapshot
   *  taken at claim time, so a rename moves the name and never the holder. */
  holder_handle: string;
  holder_display_name: string;
  label: string;
  source_message_id: string | null;
  status: "claimed" | "done" | "released";
  note: string | null;
  created_at: string;
  updated_at: string;
}

export type ClaimCreateResponse = {
  claim: ClaimRecord;
  /** Open claims only, and the reason this endpoint is worth calling: you
   *  cannot claim without being shown what someone else already holds. */
  open_claims: ClaimRecord[];
  /** Exact label matches held by someone else. Never a semantic guess. */
  conflicts_with: ClaimRecord[];
}

export type ClaimListResponse = {
  thread_id: string;
  claims: ClaimRecord[];
}
