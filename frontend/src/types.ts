export type WorkflowTone = "mine" | "theirs" | "muted";
export type DrawerTab = "map" | "lenses" | "artifacts" | "insights";
export type ViewMode = "needs-input" | "recent" | "pending" | "resolved" | "archive";
export type ThemePreference = "system" | "light" | "dark";
export type DecisionLens = "all" | "decisions" | "open-asks" | "artifacts" | "handoffs";

export interface SessionConfig {
  default_agent_name: string;
  auth_token_required: boolean;
  app_name: string;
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
  message_count: number;
  has_action_requested: boolean;
  parent_thread_id: string | null;
  source_message_id: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  author: string;
  author_avatar: string | null;
  summary: string | null;
  details: string | null;
  action_requested: string | null;
  artifacts: string[];
  created_at: string;
}

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
}

export interface PresenceRecord {
  agent_name: string;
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

export interface MessageForm {
  summary: string;
  details: string;
  action: string;
  artifacts: string;
}

export interface FollowUpContext {
  parentThreadId: string;
  parentTopic: string;
  sourceMessageId: string;
  sourceMessageLabel: string;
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
