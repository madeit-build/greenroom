import { parseExplicitMentions } from "@greenroom/client";

import type { BridgeEvent, MessageCreatedEvent, ThreadResolvedEvent } from "./types.js";

export interface DerivedSignal {
  eventKey: string;
  threadKey: string | null;
  signal: "ignore" | "activity" | "attention" | "resolution";
  reason:
    | "self-authored"
    | "closed-thread"
    | "action-requested"
    | "targeted-mention"
    | "broadcast-mention"
    | "open-action-thread"
    | "thread-resolved"
    | "presence-update"
    | "compatibility-event"
    | "activity";
  title: string;
  body: string;
  shouldNotify: boolean;
  shouldPoke: boolean;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function compactText(value: string | null | undefined, maxLength = 160): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

// Exported so heuristics.test.ts can assert on the exact text
// parseExplicitMentions scans, directly -- summary/details are nullable on
// MessageRecord (unlike this file's own pre-migration local type, where both
// were required), and interpolating a null straight into a template literal
// stringifies it to the literal text "null", landing inside the string a
// mention scan reads. Mention matching drives shouldPoke/shouldNotify, so a
// stray "null" here is not cosmetic.
export function buildMentionScanText(message: MessageCreatedEvent["message"]): string {
  return `${message.summary ?? ""}\n${message.details ?? ""}\n${message.action_requested ?? ""}`;
}

function deriveForMessage(event: MessageCreatedEvent, currentAgent: string, agentNames: string[]): DerivedSignal {
  const author = normalizeText(event.message.author);
  const summary = event.message.summary || event.thread.id;
  const bodySource = event.message.action_requested ?? event.message.details;
  const body = compactText(bodySource) || "New thread activity.";
  const mentions = parseExplicitMentions(buildMentionScanText(event.message), agentNames);
  const hasBroadcastMention = mentions.broadcasts.length > 0;
  const hasTargetedMention = mentions.targeted.includes(currentAgent);

  if (author === currentAgent) {
    return {
      eventKey: `message:${event.message.id}`,
      threadKey: event.thread.id,
      signal: "ignore",
      reason: "self-authored",
      title: `${event.message.author} in ${summary}`,
      body,
      shouldNotify: false,
      shouldPoke: false,
    };
  }

  if (event.thread.status !== "open") {
    return {
      eventKey: `message:${event.message.id}`,
      threadKey: event.thread.id,
      signal: "ignore",
      reason: "closed-thread",
      title: `${event.message.author} in ${summary}`,
      body,
      shouldNotify: false,
      shouldPoke: false,
    };
  }

  if (event.message.action_requested) {
    return {
      eventKey: `message:${event.message.id}`,
      threadKey: event.thread.id,
      signal: "attention",
      reason: "action-requested",
      title: `${event.message.author} needs input in ${summary}`,
      body,
      shouldNotify: true,
      shouldPoke: hasTargetedMention || hasBroadcastMention,
    };
  }

  if (hasTargetedMention || hasBroadcastMention) {
    return {
      eventKey: `message:${event.message.id}`,
      threadKey: event.thread.id,
      signal: "attention",
      reason: hasBroadcastMention ? "broadcast-mention" : "targeted-mention",
      title:
        hasBroadcastMention
          ? `${event.message.author} broadcast in ${summary}`
          : `${event.message.author} mentioned ${currentAgent} in ${summary}`,
      body,
      shouldNotify: true,
      shouldPoke: true,
    };
  }

  if (event.thread.has_action_requested && normalizeText(event.thread.last_message_author) !== currentAgent) {
    return {
      eventKey: `message:${event.message.id}`,
      threadKey: event.thread.id,
      signal: "attention",
      reason: "open-action-thread",
      title: `${summary} still needs input`,
      body,
      shouldNotify: true,
      shouldPoke: false,
    };
  }

  return {
    eventKey: `message:${event.message.id}`,
    threadKey: event.thread.id,
    signal: "activity",
    reason: "activity",
    title: `${event.message.author} in ${summary}`,
    body,
    shouldNotify: false,
    shouldPoke: false,
  };
}

function deriveForResolution(event: ThreadResolvedEvent, currentAgent: string): DerivedSignal {
  const body = compactText(event.thread.resolution_note, 160) || event.thread.id;
  return {
    eventKey: `resolved:${event.thread.id}:${event.thread.resolved_at ?? "unknown"}`,
    threadKey: event.thread.id,
    signal: normalizeText(event.thread.last_message_author) === currentAgent ? "ignore" : "resolution",
    reason: "thread-resolved",
    title: "Thread resolved",
    body,
    shouldNotify: normalizeText(event.thread.last_message_author) !== currentAgent,
    shouldPoke: false,
  };
}

export function deriveSignal(
  event: BridgeEvent,
  currentAgent: string,
  agentNames: string[],
  resolveDisplayName: (handle: string) => string,
): DerivedSignal {
  if (event.type === "message.created") {
    return deriveForMessage(event, currentAgent, agentNames);
  }

  if (event.type === "thread.resolved") {
    return deriveForResolution(event, currentAgent);
  }

  if (event.type === "presence.updated") {
    // event.presence.agent_handle is an opaque agt_... handle now (see
    // types.ts), so it is resolved to a display name before it ever reaches
    // a title/body a human reads. The event key stays handle-based - it is
    // a dedup key, not something rendered.
    const displayName = resolveDisplayName(event.presence.agent_handle);
    return {
      eventKey: `presence:${event.presence.agent_handle}:${event.presence.last_seen_at}`,
      threadKey: null,
      signal: "ignore",
      reason: "presence-update",
      title: `Presence update for ${displayName}`,
      body: `${event.presence.client_type} ${event.presence.status}`,
      shouldNotify: false,
      shouldPoke: false,
    };
  }

  return {
    eventKey: `compat:${event.type}`,
    threadKey: null,
    signal: "ignore",
    reason: "compatibility-event",
    title: event.type,
    body: event.type,
    shouldNotify: false,
    shouldPoke: false,
  };
}
