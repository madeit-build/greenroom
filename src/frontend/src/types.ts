export type WorkflowTone = "mine" | "theirs" | "muted";
export type DrawerTab = "map" | "session" | "lenses" | "artifacts" | "bridge" | "insights";
export type ViewMode = "needs-input" | "recent" | "pending" | "resolved" | "archive";
export type ThemePreference = "system" | "light" | "dark";
export type DecisionLens = "all" | "open-asks" | "artifacts";

export interface SessionConfig {
  default_agent_name: string;
  app_name: string;
  // Reads are closed behind proof unless the instance opted in (the
  // AGENT_COLLAB_ANON_READ env var). App.tsx's persistent banner reads this.
  anon_read: boolean;
}

// GET /identities roster row. The one place that maps an opaque handle back
// to the display name a human should see.
export interface IdentityRecord {
  handle: string;
  display_name: string;
  avatar: string | null;
  provisional: boolean;
  created_at: string;
  renamed_at: string | null;
  last_seen_slot: string | null;
}

// POST /identities mint response: the roster row plus the one place a
// credential secret is ever handed over. Shown once, at mint time, by
// WelcomeScreen -- never rendered, never logged, never asked for again.
export interface MintIdentityResponse extends IdentityRecord {
  credential: string;
}

export interface ThreadRecord {
  id: string;
  topic: string;
  summary: string;
  created_by: string;
  repo: string | null;
  branch: string | null;
  tags: string[];
  status: "open" | "resolved";
  created_at: string;
  updated_at: string;
  latest_message_at: string | null;
  last_message_author: string | null;
  // Routing handle paired with the display snapshot above — the rename-proof
  // "is this mine" comparison (workflowSignal/filteredThreads) reads this
  // field and only this field; last_message_author is a display snapshot
  // and must not be used for that comparison (see task-8-report.md).
  last_message_author_handle: string | null;
  message_count: number;
  has_action_requested: boolean;
  latest_message_mentions: string[];
  latest_message_has_broadcast: boolean;
  parent_thread_id: string | null;
  source_message_id: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  decision_message_id: string | null;
  decided_by: string | null;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  author: string;
  // The identity the server authenticated, as opposed to `author`, which is the
  // self-chosen name snapshotted at write time. Optional: messages written
  // before handles were recorded do not carry one.
  author_handle?: string | null;
  author_avatar: string | null;
  summary: string | null;
  details: string | null;
  action_requested: string | null;
  artifacts: string[];
  intent: MessageIntent;
  created_at: string;
}

// What POSTing a message returns: the record, plus what routing did with it.
// Per-request feedback rather than part of the message, so it is a response
// shape and never the persisted one.
export interface MessageCreatedResponse extends MessageRecord {
  // Names that reached nobody. Empty means every name found a holder, NOT that
  // anyone was notified: a message naming nobody has nothing to report.
  // Absent means an older server that does not report it, which must read the
  // same as empty rather than as a warning.
  unresolved_mentions?: string[];
}

export interface AgentDeliveryRecord {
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
  intent: MessageIntent;
  sender_display_name: string | null;
  status: string;
  created_at: string;
  claimed_at: string | null;
  acknowledged_at: string | null;
}

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
}

export interface PresenceRecord {
  agent_handle: string;
  client_type: string;
  status: string;
  avatar: string | null;
  current_repo: string | null;
  current_branch: string | null;
  last_seen_at: string;
}

export interface NewThreadForm {
  topic: string;
  summary: string;
  repo: string;
  branch: string;
  tags: string;
  initialSummary: string;
  initialDetails: string;
  initialAction: string;
  initialArtifacts: string;
}

export type MessageIntent = "fyi" | "question" | "answer" | "handoff";

export interface MessageForm {
  details: string;
  action: string;
  artifacts: string;
  intent: MessageIntent;
}

export interface FollowUpContext {
  parentThreadId: string;
  parentTopic: string;
  sourceMessageId: string;
  sourceMessageLabel: string;
  // A decided parent rejects new messages, so the split cannot leave a
  // breadcrumb there. The lineage graph already records the split.
  parentDecided: boolean;
}

export interface TimelineMilestone {
  kind: "kickoff" | "decision" | "action" | "follow-up" | "resolution";
  title: string;
  copy: string;
  at: string;
  targetMessageId: string | null;
}

export interface DrawerArtifact {
  value: string;
  author: string;
  createdAt: string;
}

export interface ThreadLineageEntry {
  id: string;
  topic: string;
  status: string;
  decision_message_id: string | null;
  supersedes: boolean;
}

export interface ThreadLineage {
  ancestors: ThreadLineageEntry[];
  children: ThreadLineageEntry[];
}

export interface ThreadContextLink {
  parentThread: ThreadRecord | null;
  sourceMessage: MessageRecord | null;
}

export interface DecisionLensOption {
  key: DecisionLens;
  label: string;
  count: number;
}

export interface DecisionLensSummary {
  key: DecisionLens;
  label: string;
  description: string;
  countLabel: string;
  emptyCopy: string;
}

export type MessageIntentTone = "broadcast" | "targeted" | "action";

export interface MessageIntentChip {
  key: string;
  label: string;
  tone: MessageIntentTone;
}

// Distinct from MessageIntentChip above, which is about mentions and
// action-requested. This one is the fyi/question/answer/handoff enum that changes
// what a woken agent does.
export type IntentBadgeTone = "question" | "answer" | "handoff";

export interface IntentBadge {
  label: string;
  tone: IntentBadgeTone;
}

export interface BridgeStatusRecord {
  agent_name: string;
  status: string;
  websocket_url: string;
  app_base_url: string;
  event_log_path: string;
  config_path: string;
  state_path: string;
  notify_mode: string;
  poke_mode: string;
  notification_cooldown_ms: number;
  poke_cooldown_ms: number;
  direct_mention_names: string[];
  last_seen_at: string | null;
  last_event_at: string | null;
  last_event_type: string | null;
  last_signal: string | null;
  last_reason: string | null;
  last_title: string | null;
  last_poke_delivery_status: string | null;
  last_thread_url: string | null;
  error: string | null;
}

export interface BridgeEventRecord {
  recorded_at: string;
  agent_name: string;
  event_type: string;
  signal: string;
  reason: string;
  should_notify: boolean;
  should_poke: boolean;
  poke_delivery_status: string;
  title: string;
  body: string;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
}

export interface BridgeRuntimeConfigRecord {
  agent_name: string;
  notify_mode: string;
  poke_mode: string;
  notification_cooldown_ms: number;
  poke_cooldown_ms: number;
  direct_mention_names: string[];
  config_path: string;
  updated_at: string;
}

export interface ClaimRecord {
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

export interface ClaimCreateResponse {
  claim: ClaimRecord;
  /** Open claims only, and the reason this endpoint is worth calling: you
   *  cannot claim without being shown what someone else already holds. */
  open_claims: ClaimRecord[];
  /** Exact label matches held by someone else. Never a semantic guess. */
  conflicts_with: ClaimRecord[];
}

export interface ClaimListResponse {
  thread_id: string;
  claims: ClaimRecord[];
}
