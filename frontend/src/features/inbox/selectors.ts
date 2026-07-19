// Ported verbatim from the Vue app's `useAgentCollabWorkspace.ts` composable
// (workflowSignal, filteredThreads) and `ThreadInboxPane.vue` (mentionBadges).
import type { MessageIntentTone, ThreadRecord, ViewMode, WorkflowTone } from "@/types";

export interface MentionBadge {
  label: string;
  tone: MessageIntentTone;
}

export function workflowSignal(
  thread: ThreadRecord,
  currentAgentName: string,
): { label: string; tone: WorkflowTone } {
  const actor = (thread.last_message_author || thread.created_by || "").toLowerCase();
  const mine = currentAgentName.trim().toLowerCase();

  if (thread.status !== "open") {
    return { label: "resolved", tone: "muted" };
  }
  if (thread.has_action_requested) {
    if (mine && actor && actor !== mine) {
      return { label: "needs my input", tone: "mine" };
    }
    return { label: "needs follow-up", tone: "theirs" };
  }
  if (mine && actor === mine) {
    return { label: "with others", tone: "muted" };
  }
  return { label: "active", tone: "muted" };
}

export function mentionBadges(thread: ThreadRecord, currentAgentName: string): MentionBadge[] {
  const badges: MentionBadge[] = [];
  const current = currentAgentName.trim().toLowerCase();

  if (thread.latest_message_has_broadcast) {
    badges.push({ label: "@all", tone: "broadcast" });
  }
  for (const mention of thread.latest_message_mentions) {
    badges.push({
      label: mention === current ? "@you" : `@${mention}`,
      tone: mention === current ? "targeted" : "action",
    });
  }
  if (thread.has_action_requested) {
    badges.push({ label: "action requested", tone: "action" });
  }
  return badges;
}

export function filteredThreads(
  threads: ThreadRecord[],
  view: ViewMode,
  currentAgentName: string,
): ThreadRecord[] {
  const ordered = [...threads].sort((left, right) => {
    const leftDate = new Date(left.latest_message_at || left.updated_at).getTime();
    const rightDate = new Date(right.latest_message_at || right.updated_at).getTime();
    return rightDate - leftDate;
  });

  switch (view) {
    case "needs-input":
      return ordered.filter(
        (thread) => thread.status === "open" && workflowSignal(thread, currentAgentName).tone === "mine",
      );
    case "pending":
      return ordered.filter((thread) => thread.status === "open" && thread.has_action_requested);
    case "resolved":
    case "archive":
      return ordered.filter((thread) => thread.status === "resolved");
    case "recent":
    default:
      return ordered.filter((thread) => thread.status === "open");
  }
}
