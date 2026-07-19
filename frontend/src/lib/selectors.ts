// Shared pure selector used by both the inbox seam (ThreadCard, filteredThreads)
// and the workspace seam (ThreadWorkspace's header pill). Promoted here during
// integration so the two seams don't carry duplicate copies of the same logic.
import type { ThreadRecord, WorkflowTone } from "@/types";

export function workflowSignal(thread: ThreadRecord, currentAgentName: string): { label: string; tone: WorkflowTone } {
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
