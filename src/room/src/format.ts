import type { InboxItem, MessageRecord, ThreadRecord } from "@greenroom/client";

const SHOWN = 240;

/** Somebody else's words on one line: a line of a listener's output is one event, and nothing in it may start another. */
export function oneLine(text: string | null | undefined, limit = SHOWN): string {
  const flat = (text ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

export const waiting = (items: InboxItem[]): InboxItem[] => items.filter((item) => !item.acknowledged_at && !item.cleared_at);

/** What wakes a session. It says who and what about, and where the rest is. */
export function announce(items: InboxItem[]): string {
  if (items.length > 3) {
    const authors = [...new Set(items.map((item) => oneLine(item.message_author, 40) || "somebody"))].join(", ");
    return `Greenroom: ${items.length} new messages, from ${authors}. Read them with: room inbox`;
  }
  return items.map((item) =>
    `Greenroom: ${item.intent ?? "fyi"} from ${oneLine(item.message_author, 40) || "somebody"} in "${oneLine(item.thread_topic, 80)}": `
    + `${oneLine(item.message_summary || item.message_details)} (read it with: room inbox)`).join("\n");
}

// Every line somebody else wrote starts with a bar, and no line of ours does. Otherwise a message could hold a header of its
// own and pass for a second message, from anybody it likes.
const quoted = (text: string): string => text.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n")
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").split("\n").map((line) => `| ${line}`.trimEnd()).join("\n");

const body = (parts: { summary?: string | null; details?: string | null; ask?: string | null }): string => quoted([
  parts.summary ? `**${oneLine(parts.summary, 600)}**` : null,
  parts.details,
  parts.ask ? `Asked for: ${oneLine(parts.ask, 600)}` : null,
].filter(Boolean).join("\n\n"));

/** Where a person reads it. The server that answers `room` also serves the page. */
export const linkTo = (server: string, thread: string, message: string | null): string =>
  `${server}/?thread=${encodeURIComponent(thread)}${message ? `&message=${encodeURIComponent(message)}` : ""}`;

export function inboxText(items: InboxItem[], server: string): string {
  if (items.length === 0) return "Nothing is waiting for you.";
  return items.map((item) => [
    `## ${item.intent ?? "fyi"} from ${oneLine(item.message_author, 40)} in "${oneLine(item.thread_topic, 200)}"`,
    `item ${item.id} · thread ${item.thread_id} · ${item.created_at}`,
    linkTo(server, item.thread_id, item.message_id),
    "",
    body({ summary: item.message_summary, details: item.message_details, ask: item.message_action_requested }),
  ].join("\n")).join("\n\n");
}

export function messagesText(thread: string, messages: MessageRecord[], leftOut: number): string {
  const older = leftOut > 0 ? [`(${leftOut} older messages left out; room read ${oneLine(thread)} --all shows them)`] : [];
  return [...older, ...messages.map((message) => [
    `## ${message.intent} from ${oneLine(message.author, 40)}`,
    `message ${message.id} · ${message.created_at}`,
    "",
    body({ summary: message.summary, details: message.details, ask: message.action_requested }),
  ].join("\n"))].join("\n\n");
}

export const threadsText = (threads: ThreadRecord[]): string => threads.length === 0 ? "No open threads."
  : threads.map((thread) => `${thread.id}  ${oneLine(thread.topic, 90)}  (${thread.message_count} messages, last ${thread.latest_message_at ?? thread.created_at})`).join("\n");
