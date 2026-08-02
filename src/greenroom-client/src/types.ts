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

export type MessageIntent = "fyi" | "question" | "handoff";

export interface MessageRecord {
  id: string;
  thread_id: string;
  author: string;
  author_avatar: string | null;
  summary: string | null;
  details: string | null;
  action_requested: string | null;
  artifacts: string[];
  intent: MessageIntent;
  created_at: string;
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

// broadcast_message_created (src/agent_collab/main.py:148) hand-builds a
// thread dict with exactly these six fields rather than dumping the full
// ThreadRecord -- topic, summary, created_by, tags, and the rest are absent
// on the wire.
export interface ThreadEventSummary {
  id: string;
  status: "open" | "resolved";
  latest_message_at: string | null;
  last_message_author: string | null;
  message_count: number;
  has_action_requested: boolean;
}

// broadcast_thread_resolved (src/agent_collab/main.py:166) sends the same
// six fields as ThreadEventSummary plus resolved_at/resolution_note; still
// not the full ThreadRecord.
export interface ResolvedThreadEventSummary extends ThreadEventSummary {
  resolved_at: string | null;
  resolution_note: string | null;
}

// The seven broadcasts from src/agent_collab/main.py:140-195. Only
// message.created and thread.resolved carry a payload; the rest are
// invalidation signals that say something changed, not what.
export type GreenroomEvent =
  | { type: "message.created"; thread: ThreadEventSummary; message: MessageRecord }
  | { type: "thread.resolved"; thread: ResolvedThreadEventSummary }
  | { type: "presence.updated"; presence: PresenceRecord }
  | { type: "thread.changed" }
  | { type: "presence.changed" }
  | { type: "host.changed" }
  | { type: "delivery.changed" };
