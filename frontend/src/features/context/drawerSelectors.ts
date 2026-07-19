// Ported verbatim from the Vue app's `useAgentCollabWorkspace.ts` composable
// (`drawerArtifacts`, `decisionLensOptions`, and the message-classification
// helpers `decisionLensOptions` counts against).
import type { DecisionLensOption, DrawerArtifact, MessageRecord } from "@/types";

function isDecisionMessage(message: MessageRecord): boolean {
  const summary = (message.summary || "").trim();
  const details = (message.details || "").trim();
  return Boolean(
    summary
      && summary !== "No summary"
      && (details.length >= 140 || summary.length >= 36 || message.artifacts.length > 0),
  );
}

function isOpenAskMessage(message: MessageRecord): boolean {
  return Boolean((message.action_requested || "").trim());
}

function isArtifactMessage(message: MessageRecord): boolean {
  return message.artifacts.length > 0;
}

function isHandoffMessage(message: MessageRecord): boolean {
  const summary = (message.summary || "").trim();
  const details = (message.details || "").trim().toLowerCase();
  return Boolean(
    summary.startsWith("Created follow-up thread:")
      || details.includes("follow-up thread")
      || details.includes("handoff")
      || details.includes("review")
      || details.includes("take it from here"),
  );
}

// Dedups repeated artifact values within the same message, but keeps the same
// value if it recurs in a different message — matches the Vue composable's
// `${artifact}:${message.id}` dedup key exactly.
export function drawerArtifacts(messages: MessageRecord[]): DrawerArtifact[] {
  const seen = new Set<string>();
  const artifacts: DrawerArtifact[] = [];
  for (const message of messages) {
    for (const artifact of message.artifacts || []) {
      const key = `${artifact}:${message.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      artifacts.push({ value: artifact, author: message.author, createdAt: message.created_at });
    }
  }
  return artifacts;
}

export function decisionLensOptions(messages: MessageRecord[]): DecisionLensOption[] {
  return [
    { key: "all", label: "All", count: messages.length },
    { key: "decisions", label: "Decisions", count: messages.filter(isDecisionMessage).length },
    { key: "open-asks", label: "Open asks", count: messages.filter(isOpenAskMessage).length },
    { key: "artifacts", label: "Artifacts", count: messages.filter(isArtifactMessage).length },
    { key: "handoffs", label: "Handoffs", count: messages.filter(isHandoffMessage).length },
  ];
}
