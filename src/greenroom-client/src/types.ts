// GET /identities roster row, the one place that maps an opaque handle back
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

export interface PresenceRecord {
  agent_handle: string;
  client_type: string;
  status: string;
  avatar: string | null;
  current_repo: string | null;
  current_branch: string | null;
  last_seen_at: string;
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

export type MessageIntent = "fyi" | "question" | "answer" | "handoff";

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
// Per-request feedback, so it is a response shape rather than part of the
// message. An empty list means every name found a holder, not that anyone was
// notified - a message naming nobody has nothing to report.
export interface MessageCreatedResponse extends MessageRecord {
  unresolved_mentions?: string[];
}

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
}

export interface ThreadMessagesAfterResponse {
  thread_id: string;
  after: string | null;
  messages: MessageRecord[];
}

// The server hand-builds this with exactly these six fields rather than
// dumping the full ThreadRecord; topic, summary, created_by, tags, and the
// rest are absent on the wire.
export interface ThreadEventSummary {
  id: string;
  status: "open" | "resolved";
  latest_message_at: string | null;
  last_message_author: string | null;
  message_count: number;
  has_action_requested: boolean;
}

// Same six fields as ThreadEventSummary plus resolved_at/resolution_note;
// still not the full ThreadRecord.
export interface ResolvedThreadEventSummary extends ThreadEventSummary {
  resolved_at: string | null;
  resolution_note: string | null;
}

// Only message.created and thread.resolved carry a payload; the rest are
// invalidation signals that say something changed, not what.
export type GreenroomEvent =
  | { type: "message.created"; thread: ThreadEventSummary; message: MessageRecord }
  | { type: "thread.resolved"; thread: ResolvedThreadEventSummary }
  | { type: "presence.updated"; presence: PresenceRecord }
  | { type: "thread.changed" }
  | { type: "presence.changed" }
  | { type: "identity.changed" }
  | { type: "claim.changed" }
  | { type: "host.changed" }
  | { type: "delivery.changed" };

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

// One thing addressed to an identity, with the message it is about folded in.
export interface InboxItem {
  id: string;
  agent_handle: string;
  thread_id: string;
  message_id: string | null;
  reason: string;
  created_at: string;
  acknowledged_at: string | null;
  cleared_at: string | null;
  thread_topic: string | null;
  message_author: string | null;
  message_summary: string | null;
  message_details: string | null;
  message_action_requested: string | null;
  intent: MessageIntent | null;
}
