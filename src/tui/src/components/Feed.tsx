import { Box, Text } from "ink";

import type { MessageIntent, MessageRecord } from "@greenroom/client";

export interface FeedProps {
  messages: MessageRecord[];
  height: number;
  resolveName: (handle: string) => string;
}

const INTENT_MARKERS: Record<MessageIntent, string> = {
  question: "?",
  handoff: "→",
  fyi: "·",
};

function markerFor(intent: string): string {
  return INTENT_MARKERS[intent as MessageIntent] ?? INTENT_MARKERS.fyi;
}

function markerColor(intent: string): "cyan" | "yellow" | undefined {
  if (intent === "question") return "cyan";
  if (intent === "handoff") return "yellow";
  return undefined;
}

const NO_CONTENT_PLACEHOLDER = "(no content)";

function bodyFor(message: MessageRecord): { caption: string | null; body: string } {
  const summary = (message.summary ?? "").trim();
  const details = (message.details ?? "").trim();
  if (details) {
    return { caption: summary || null, body: details };
  }
  return { caption: null, body: summary || NO_CONTENT_PLACEHOLDER };
}

// Estimates use this floor rather than the real terminal width, since
// Greenroom must stay usable at 60 columns. A narrower terminal only ever
// needs more wrapped lines per message, so estimating at the narrowest
// supported width keeps this an upper bound and the windowing conservative
// rather than short.
const MIN_SUPPORTED_COLUMNS = 60;

function wrappedLineCount(text: string, columns: number): number {
  if (!text) return 0;
  return text
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / columns)), 0);
}

function estimatedRows(message: MessageRecord): number {
  const { caption, body } = bodyFor(message);
  const action = (message.action_requested ?? "").trim();
  let rows = 1; // the marker + author header line
  if (caption) rows += wrappedLineCount(caption, MIN_SUPPORTED_COLUMNS);
  rows += wrappedLineCount(body, MIN_SUPPORTED_COLUMNS);
  if (action) rows += wrappedLineCount(`action requested: ${action}`, MIN_SUPPORTED_COLUMNS);
  return rows;
}

// Bounds what's mounted by estimated rendered rows, not message count,
// since a single wrapped message can span several terminal lines. The
// newest message always keeps a slot even if it alone exceeds the budget,
// since dropping it would hide the most recent thing said.
export function windowToHeight(messages: MessageRecord[], height: number): MessageRecord[] {
  const windowed: MessageRecord[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    const rows = estimatedRows(candidate);
    if (windowed.length > 0 && used + rows > height) break;
    windowed.unshift(candidate);
    used += rows;
  }
  return windowed;
}

interface MessageRowProps {
  message: MessageRecord;
  resolveName: (handle: string) => string;
}

function MessageRow({ message, resolveName }: MessageRowProps) {
  const { caption, body } = bodyFor(message);
  const action = (message.action_requested ?? "").trim();
  return (
    <Box flexDirection="column">
      <Text>
        <Text color={markerColor(message.intent)}>{markerFor(message.intent)} </Text>
        <Text bold>{resolveName(message.author)}</Text>
      </Text>
      {caption ? <Text dimColor>{caption}</Text> : null}
      <Text>{body}</Text>
      {action ? <Text color="yellow">{`action requested: ${action}`}</Text> : null}
    </Box>
  );
}

// Ink clips overflow only at the bottom, and messages render oldest-first,
// so clipping alone would cut off the newest messages instead of the
// oldest. The clip here is just a backstop for `windowToHeight`
// under-counting by a line or two, not the thing that decides what's shown.
export function Feed({ messages, height, resolveName }: FeedProps) {
  const windowed = windowToHeight(messages, height);
  return (
    <Box flexDirection="column" height={height} overflowY="hidden">
      {windowed.length === 0 ? (
        <Text dimColor>No messages yet.</Text>
      ) : (
        windowed.map((message) => (
          <MessageRow key={message.id} message={message} resolveName={resolveName} />
        ))
      )}
    </Box>
  );
}
