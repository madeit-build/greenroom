// Ported verbatim from the Vue app's useAgentCollabWorkspace.ts
// `timelineMilestones` computed.
import type { MessageRecord, ThreadRecord, TimelineMilestone } from "@/types";

export function buildTimelineMilestones(thread: ThreadRecord, messages: MessageRecord[]): TimelineMilestone[] {
  const milestones: TimelineMilestone[] = [
    { kind: "kickoff", title: "Thread opened", copy: thread.summary, at: thread.created_at, targetMessageId: null },
  ];

  for (const message of messages) {
    const summary = (message.summary || "").trim();
    const details = (message.details || "").trim();

    if (summary.startsWith("Created follow-up thread:")) {
      milestones.push({
        kind: "follow-up",
        title: summary,
        copy: details || "Follow-up thread created.",
        at: message.created_at,
        targetMessageId: message.id,
      });
      continue;
    }

    if (message.action_requested) {
      milestones.push({
        kind: "action",
        title: summary || "Action requested",
        copy: message.action_requested,
        at: message.created_at,
        targetMessageId: message.id,
      });
      continue;
    }

    if (summary && summary !== "No summary" && (details.length >= 140 || summary.length >= 36 || message.artifacts.length > 0)) {
      milestones.push({
        kind: "decision",
        title: summary,
        copy: details || "Decision point",
        at: message.created_at,
        targetMessageId: message.id,
      });
    }
  }

  if (thread.resolved_at) {
    milestones.push({
      kind: "resolution",
      title: "Thread resolved",
      copy: thread.resolution_note || "Resolution recorded.",
      at: thread.resolved_at,
      targetMessageId: null,
    });
  }

  return milestones;
}
