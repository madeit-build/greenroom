// Ported verbatim from the Vue app's `useAgentCollabWorkspace.ts` composable
// (workflowSignal, filteredThreads) and `ThreadInboxPane.vue` (mentionBadges).
// workflowSignal itself now lives in `@/lib/selectors` (shared with the
// workspace seam) and is re-exported here so existing consumers/imports in
// this seam don't need to change.
import type { MessageIntentTone, ThreadRecord, ViewMode } from "@/types";
import { workflowSignal } from "@/lib/selectors";

export { workflowSignal };

export interface MentionBadge {
  label: string;
  tone: MessageIntentTone;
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
  currentIdentityHandle?: string | null,
): ThreadRecord[] {
  const ordered = [...threads].sort((left, right) => {
    const leftDate = new Date(left.latest_message_at || left.updated_at).getTime();
    const rightDate = new Date(right.latest_message_at || right.updated_at).getTime();
    return rightDate - leftDate;
  });

  switch (view) {
    case "needs-input":
      return ordered.filter(
        (thread) =>
          thread.status === "open" &&
          workflowSignal(thread, currentAgentName, currentIdentityHandle).tone === "mine",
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
