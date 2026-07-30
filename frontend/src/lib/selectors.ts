// Shared pure selector used by both the inbox seam (ThreadCard, filteredThreads)
// and the workspace seam (ThreadWorkspace's header pill). Promoted here during
// integration so the two seams don't carry duplicate copies of the same logic.
import type { ThreadRecord, WorkflowTone } from "@/types";

// currentIdentityHandle enables a rename-proof comparison: when this thread's
// last message carries a handle snapshot (threads.last_message_author_handle,
// not yet populated by the API as of the identity-handle migration — see
// task-8-report.md), prefer comparing handles over display names, since a
// display name can change out from under an old message's author snapshot.
// Falls back to the pre-existing display-name comparison whenever either
// side of the handle comparison is unavailable, so this stays correct today
// and activates automatically once the backend starts sending the handle.
export function workflowSignal(
  thread: ThreadRecord,
  currentAgentName: string,
  currentIdentityHandle?: string | null,
): { label: string; tone: WorkflowTone } {
  const handleActor = thread.last_message_author_handle?.toLowerCase() || null;
  const nameActor = (thread.last_message_author || thread.created_by || "").toLowerCase();
  const handleMine = currentIdentityHandle?.trim().toLowerCase() || null;

  const actor = handleActor ?? nameActor;
  const mine = handleActor && handleMine ? handleMine : currentAgentName.trim().toLowerCase();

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
