// Pure selectors ported from the Vue app's useAgentCollabWorkspace.ts
// composable. Seam-local per the plan (Integration promotes any selector a
// second seam also needs, e.g. workflowSignal is duplicated in Seam A).
import { parseExplicitMentions } from "@/lib/mentions";
import type {
  DecisionLens,
  DecisionLensSummary,
  MessageIntentChip,
  MessageRecord,
  ThreadRecord,
  WorkflowTone,
} from "@/types";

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

  if ((message.action_requested || "").trim()) {
    chips.push({ key: "action-requested", label: "action requested", tone: "action" });
  }

  return chips;
}

export function isDecisionMessage(message: MessageRecord): boolean {
  const summary = (message.summary || "").trim();
  const details = (message.details || "").trim();
  return Boolean(
    summary
      && summary !== "No summary"
      && (details.length >= 140 || summary.length >= 36 || message.artifacts.length > 0),
  );
}

export function isOpenAskMessage(message: MessageRecord): boolean {
  return Boolean((message.action_requested || "").trim());
}

export function isArtifactMessage(message: MessageRecord): boolean {
  return message.artifacts.length > 0;
}

export function isHandoffMessage(message: MessageRecord): boolean {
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

function decisionScore(message: MessageRecord): number {
  const summary = (message.summary || "").trim();
  const details = (message.details || "").trim();
  return summary.length + Math.min(details.length, 320) + (message.artifacts.length * 80);
}

function askScore(message: MessageRecord): number {
  return ((message.action_requested || "").trim().length * 2) + Math.min((message.details || "").trim().length, 180);
}

function artifactScore(message: MessageRecord): number {
  return (message.artifacts.length * 100) + Math.min((message.details || "").trim().length, 120);
}

function handoffScore(message: MessageRecord): number {
  const summary = (message.summary || "").trim().toLowerCase();
  const details = (message.details || "").trim().toLowerCase();
  let score = 0;
  if (summary.startsWith("created follow-up thread:")) score += 200;
  if (details.includes("follow-up thread")) score += 80;
  if (details.includes("handoff")) score += 60;
  if (details.includes("review")) score += 40;
  if (details.includes("take it from here")) score += 40;
  return score;
}

export function lensMessages(messages: MessageRecord[], lens: DecisionLens): MessageRecord[] {
  const copy = [...messages];
  switch (lens) {
    case "decisions":
      return copy
        .filter(isDecisionMessage)
        .sort((left, right) => decisionScore(right) - decisionScore(left) || messageTime(right) - messageTime(left));
    case "open-asks":
      return copy
        .filter(isOpenAskMessage)
        .sort((left, right) => askScore(right) - askScore(left) || messageTime(right) - messageTime(left));
    case "artifacts":
      return copy
        .filter(isArtifactMessage)
        .sort((left, right) => artifactScore(right) - artifactScore(left) || messageTime(right) - messageTime(left));
    case "handoffs":
      return copy
        .filter(isHandoffMessage)
        .sort((left, right) => handoffScore(right) - handoffScore(left) || messageTime(right) - messageTime(left));
    case "all":
    default:
      return copy;
  }
}

export function decisionLensSummary(lens: DecisionLens, count: number): DecisionLensSummary {
  switch (lens) {
    case "decisions":
      return {
        key: "decisions",
        label: "Decisions",
        description: "Pull the strongest decision points to the top so the thread reads like a distilled record.",
        countLabel: `${count} decision${count === 1 ? "" : "s"}`,
        emptyCopy: "No decision-heavy messages in this thread yet.",
      };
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
    case "handoffs":
      return {
        key: "handoffs",
        label: "Handoffs",
        description: "Highlight moments where work was delegated, split, or explicitly passed along.",
        countLabel: `${count} handoff${count === 1 ? "" : "s"}`,
        emptyCopy: "No obvious handoff moments in this thread yet.",
      };
    case "all":
    default:
      return {
        key: "all",
        label: "All activity",
        description: "Read the full thread chronologically with every decision, ask, artifact, and handoff intact.",
        countLabel: `${count} message${count === 1 ? "" : "s"}`,
        emptyCopy: "No messages in this thread yet.",
      };
  }
}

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
