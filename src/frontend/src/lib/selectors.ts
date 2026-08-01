// Shared pure selector used by both the inbox seam (ThreadCard, filteredThreads)
// and the workspace seam (ThreadWorkspace's header pill). Promoted here during
// integration so the two seams don't carry duplicate copies of the same logic.
import type { ThreadRecord, WorkflowTone } from "@/types";

// Rename-proof "is this mine" comparison: reads last_message_author_handle
// and currentIdentityHandle only. last_message_author is a display snapshot
// and must NOT feed this comparison — a display name can change out from
// under an old message's author snapshot, which is exactly the bug handles
// exist to prevent (see task-8-report.md).
//
// No case-folding here (unlike the old display-name comparison): handles are
// case-exact on the wire (X-Identity-Handle is only `.strip()`'d server-side,
// never lowercased — see security.py), so folding case here would treat
// theoretically-distinct handles as equal instead of comparing the two
// opaque identifiers exactly as issued.
export function workflowSignal(
  thread: ThreadRecord,
  currentIdentityHandle: string | null,
): { label: string; tone: WorkflowTone } {
  const actor = (thread.last_message_author_handle || "").trim();
  const mine = (currentIdentityHandle || "").trim();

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
