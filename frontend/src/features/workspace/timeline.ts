// Ported verbatim from the Vue app's useAgentCollabWorkspace.ts
// `timelineMilestones` computed.
import type { MessageRecord, ThreadRecord, TimelineMilestone } from "@/types";
import { firstLine } from "./selectors";

export function buildTimelineMilestones(thread: ThreadRecord, messages: MessageRecord[]): TimelineMilestone[] {
  const milestones: TimelineMilestone[] = [
    { kind: "kickoff", title: "Thread opened", copy: thread.summary, at: thread.created_at, targetMessageId: null },
  ];

  for (const message of messages) {
    const summary = (message.summary || "").trim();
    const details = (message.details || "").trim();
    // The composer never sends an authored summary, so the milestone label
    // is derived here, display-only, the same way the delivery boundary
    // derives it server-side (see summaries.first_line) -- never stored.
    const derivedSummary = summary || firstLine(details) || "";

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
        title: derivedSummary || "Action requested",
        copy: message.action_requested,
        at: message.created_at,
        targetMessageId: message.id,
      });
      continue;
    }

    if (
      derivedSummary &&
      derivedSummary !== "No summary" &&
      (details.length >= 140 || derivedSummary.length >= 36 || message.artifacts.length > 0)
    ) {
      milestones.push({
        kind: "decision",
        title: derivedSummary,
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
