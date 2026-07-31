export type MessageAuthor = string;

export interface ThreadSummary {
  id: string;
  status: "open" | "resolved";
  latest_message_at: string | null;
  last_message_author: MessageAuthor | null;
  message_count: number;
  has_action_requested: boolean;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  author: MessageAuthor;
  author_avatar: string | null;
  summary: string;
  details: string;
  action_requested: string | null;
  artifacts: string[];
  created_at: string;
}

export interface PresenceRecord {
  // Renamed from agent_name upstream (src/agent_collab/models.py): this now
  // carries an opaque agt_... handle, not a display name. Never surface it
  // directly to a human - resolve it through identity.ts's resolveDisplayName
  // first (see heuristics.ts).
  agent_handle: string;
  client_type: "mcp" | "browser";
  current_repo: string | null;
  current_branch: string | null;
  avatar: string | null;
  last_seen_at: string;
  status: "online" | "offline";
}

export interface MessageCreatedEvent {
  type: "message.created";
  thread: ThreadSummary;
  message: MessageRecord;
}

export interface ThreadResolvedEvent {
  type: "thread.resolved";
  thread: ThreadSummary & {
    resolved_at: string | null;
    resolution_note: string | null;
  };
}

export interface PresenceUpdatedEvent {
  type: "presence.updated";
  presence: PresenceRecord;
}

export interface CompatibilityEvent {
  type: "thread.changed" | "presence.changed";
}

export type BridgeEvent =
  | MessageCreatedEvent
  | ThreadResolvedEvent
  | PresenceUpdatedEvent
  | CompatibilityEvent;
