export type ThreadStatus = "open" | "resolved";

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
  author_avatar: string | null;
  summary: string;
  details: string;
  action_requested: string | null;
  artifacts: string[];
  created_at: string;
};

export type ThreadMessagesAfterResponse = {
  thread_id: string;
  after: string | null;
  messages: MessageRecord[];
};

export type ThreadReadCursorRecord = {
  thread_id: string;
  agent_name: string;
  last_read_message_id: string | null;
  last_read_at: string;
};

export type ThreadDetail = {
  thread: ThreadRecord;
  messages: MessageRecord[];
};

export type PresenceRecord = {
  agent_name: string;
  client_type: "mcp" | "browser";
  current_repo: string | null;
  current_branch: string | null;
  avatar: string | null;
  last_seen_at: string;
  status: "online" | "offline";
};

export type AgentAttentionRecord = {
  id: string;
  agent_name: string;
  thread_id: string;
  message_id: string;
  reason: "targeted-mention" | "broadcast-mention";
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
  agent_name: string;
  pending_count: number;
  summary: string;
  inbox: AgentAttentionRecord[];
};

export type HostCapability =
  | "acknowledge"
  | "claim"
  | "inject_turn"
  | "interrupt"
  | "notify"
  | "open_thread_url"
  | "resume"
  | "steer";

export type CodexRpcTransport = "in_process" | "stdio" | "websocket";

export type CodexRpcSessionTopology = "sealed-local-tui" | "shared-app-server";

export type CodexRpcThreadStatus = "unknown" | "idle" | "active";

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

export type ClaudeCodeTransport = "ipc" | "stdio" | "websocket";

export type ClaudeCodeSessionTopology = "sealed-local-cli" | "shared-bridge";

export type ClaudeCodeApprovalState = "unknown" | "idle" | "waitingOnApproval";
export type ClaudeCodeSessionState = "unknown" | "idle" | "active";

export type ClaudeCodeHostMetadata = {
  client: string;
  transport: ClaudeCodeTransport;
  session_topology: ClaudeCodeSessionTopology;
  session_id?: string;
  endpoint?: string;
  cwd?: string;
  pid?: number;
  transcript_path?: string;
  approval_state?: ClaudeCodeApprovalState;
  session_state?: ClaudeCodeSessionState;
};

export type HostRegistrationRecord = {
  agent_name: string;
  host_id: string;
  host_type: string;
  display_name: string | null;
  capabilities: string[];
  metadata: Record<string, unknown>;
  priority: number;
  last_seen_at: string;
  status: "online" | "offline";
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
  agent_name: string;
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
  agent_name: string;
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
  status: "pending" | "claimed" | "acknowledged";
  created_at: string;
  claimed_at: string | null;
  acknowledged_at: string | null;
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
