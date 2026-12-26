// Pure selectors ported from the Vue app's useAgentCollabWorkspace.ts
// composable. workflowSignal was duplicated in the inbox seam (Seam A); it
// now lives in `@/lib/selectors` and is re-exported here so this seam's
// existing imports (ThreadWorkspace.tsx, this file's own tests) don't change.
import { parseExplicitMentions } from "@/lib/mentions";
import { workflowSignal } from "@/lib/selectors";
import type { DecisionLens, DecisionLensSummary, IntentBadge, MessageIntent, MessageIntentChip, MessageRecord } from "@/types";

export { workflowSignal };

export function combinedMessageText(message: MessageRecord): string {
  return `${message.summary || ""}\n${message.details || ""}\n${message.action_requested || ""}`;
}

export function messageTime(message: MessageRecord): number {
  return new Date(message.created_at).getTime();
}

export function messageIntentChips(message: MessageRecord, knownAgentHandles: string[]): MessageIntentChip[] {
  const text = combinedMessageText(message);
  const chips: MessageIntentChip[] = [];
  const seen = new Set<string>();
  const mentions = parseExplicitMentions(text, knownAgentHandles);

  for (const label of mentions.broadcasts) {
    if (!seen.has(label)) {
      seen.add(label);
      chips.push({ key: label, label, tone: "broadcast" });
    }
  }

  for (const handle of mentions.targeted) {
    const label = `@${handle}`;
    if (!seen.has(label)) {
      seen.add(label);
      chips.push({ key: label, label, tone: "targeted" });
    }
  }

  return chips;
}

// fyi is most traffic, so badging it is noise. The ones that need someone, or
// settle what someone asked, carry a chip. Anything unrecognised is treated as
// fyi, matching how every other consumer defaults defensively.
export function intentBadge(intent: MessageIntent): IntentBadge | null {
  if (intent === "question") return { label: "question", tone: "question" };
  if (intent === "answer") return { label: "answer", tone: "answer" };
  if (intent === "handoff") return { label: "handoff", tone: "handoff" };
  return null;
}

export function isOpenAskMessage(message: MessageRecord): boolean {
  return Boolean((message.action_requested || "").trim());
}

export function isArtifactMessage(message: MessageRecord): boolean {
  return message.artifacts.length > 0;
}

function askScore(message: MessageRecord): number {
  return ((message.action_requested || "").trim().length * 2) + Math.min((message.details || "").trim().length, 180);
}

function artifactScore(message: MessageRecord): number {
  return (message.artifacts.length * 100) + Math.min((message.details || "").trim().length, 120);
}

export function lensMessages(messages: MessageRecord[], lens: DecisionLens): MessageRecord[] {
  const copy = [...messages];
  switch (lens) {
    case "open-asks":
      return copy
        .filter(isOpenAskMessage)
        .sort((left, right) => askScore(right) - askScore(left) || messageTime(right) - messageTime(left));
    case "artifacts":
      return copy
        .filter(isArtifactMessage)
        .sort((left, right) => artifactScore(right) - artifactScore(left) || messageTime(right) - messageTime(left));
    case "all":
    default:
      return copy;
  }
}

export function decisionLensSummary(lens: DecisionLens, count: number): DecisionLensSummary {
  switch (lens) {
    case "open-asks":
      return {
        key: "open-asks",
        label: "Open asks",
        description: "Surface unresolved asks first so you can respond without rereading the whole thread.",
        countLabel: `${count} open ask${count === 1 ? "" : "s"}`,
        emptyCopy: "No open asks are currently captured in the thread.",
      };
    case "artifacts":
      return {
        key: "artifacts",
        label: "Artifacts",
        description: "Bias toward messages that carry references, files, and concrete implementation breadcrumbs.",
        countLabel: `${count} artifact message${count === 1 ? "" : "s"}`,
        emptyCopy: "No artifact-bearing messages in this thread yet.",
      };
    case "all":
    default:
      return {
        key: "all",
        label: "All activity",
        description: "Read the full thread chronologically with every ask and artifact intact.",
        countLabel: `${count} message${count === 1 ? "" : "s"}`,
        emptyCopy: "No messages in this thread yet.",
      };
  }
}

export function normalizedArtifacts(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function normalizedTags(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

// Mirrors `first_line` in src/agent_collab/summaries.py: the first non-empty
// line, trimmed, capped at SUMMARY_MAX_LENGTH characters including a single
// trailing "…". Display-only -- callers must never write the result back
// onto a message record or send it to the API; the backend already derives
// and owns the persisted-nowhere short form for delivery.
const SUMMARY_MAX_LENGTH = 120;

export function firstLine(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.length > SUMMARY_MAX_LENGTH) {
      return `${line.slice(0, SUMMARY_MAX_LENGTH - 1).trimEnd()}…`;
    }
    return line;
  }
  return null;
}
