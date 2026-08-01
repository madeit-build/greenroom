// Ported verbatim from the Vue app's `useAgentCollabWorkspace.ts` composable
// (`drawerArtifacts`, `decisionLensOptions`, and the message-classification
// helpers `decisionLensOptions` counts against).
import type { DecisionLensOption, DrawerArtifact, MessageRecord } from "@/types";

function isOpenAskMessage(message: MessageRecord): boolean {
  return Boolean((message.action_requested || "").trim());
}

function isArtifactMessage(message: MessageRecord): boolean {
  return message.artifacts.length > 0;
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
    { key: "open-asks", label: "Open asks", count: messages.filter(isOpenAskMessage).length },
    { key: "artifacts", label: "Artifacts", count: messages.filter(isArtifactMessage).length },
  ];
}
