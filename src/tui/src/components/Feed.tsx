import { Box, Text } from "ink";

import type { MessageIntent, MessageRecord } from "@greenroom/client";

export interface FeedProps {
  messages: MessageRecord[];
  height: number;
  resolveName: (handle: string) => string;
}

// The three values MessageIntent has ever had (agent_collab/models.py:47-53,
// mirrored by @greenroom/client's MessageIntent). An intent value the server
// adds later falls through to the fyi marker below -- the same defensive
// default the frontend's intentBadge() (selectors.ts) uses for an intent it
// does not recognise either.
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

// `summary` and `details` are both nullable on the wire (MessageRecord in
// @greenroom/client/types.js) even though the server's own create-request
// validation requires `details` to be non-empty (MessageCreateRequest in
// models.py) -- see task 9's brief for the mismatch this guards against.
// `details` is the actual message body, so it takes precedence for the
// feed's main line; `summary` -- an authored short form, see
// derive_delivery_summary in summaries.py -- is shown as a caption above it
// only when both are present, so it is never silently dropped. Never prints
// the literal word "null" for either.
function bodyFor(message: MessageRecord): { caption: string | null; body: string } {
  const summary = (message.summary ?? "").trim();
  const details = (message.details ?? "").trim();
  if (details) {
    return { caption: summary || null, body: details };
  }
  return { caption: null, body: summary || NO_CONTENT_PLACEHOLDER };
}

// Windowing estimates wrapped line counts at this floor, not whatever the
// real terminal happens to be -- the one width Greenroom's TUI is
// contractually required to stay usable at (the plan's 60-column
// constraint, exercised live in Header.test.tsx). A narrower terminal needs
// MORE wrapped lines per message, never fewer, so an estimate made at the
// narrowest supported width is already an upper bound on the true line
// count at any wider terminal -- windowing against it can only end up
// conservative (a little empty space at the bottom), never actually short
// (an overflow Box height below cannot catch).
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

// Selects the newest run of messages whose *estimated rendered rows* fit
// within `height`, walking backward from the newest. This is the part that
// actually bounds what gets mounted -- a plain `messages.slice(-height)`
// treats `height` as a message count, and a single message that wraps
// across several terminal lines makes that undercount how much vertical
// space the feed will actually need. Exported so Feed.test.tsx can assert
// the windowing decision directly, not only through a rendered frame.
//
// The newest message always keeps a slot, even if it alone would blow the
// budget: dropping it to make room for nothing would leave the most recent
// thing said off screen, which is worse than a slightly crowded last row --
// and the Box below still clips whatever tail this estimate under-counts.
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

// A pure function of props -- no fetches, no store access, no side effects.
// All state and every side effect live in room.ts; this only ever renders
// whatever RoomState.messages it is handed, windowed to `height` rows.
//
// The Box below fixes its own height and clips vertical overflow. That is a
// backstop, not the mechanism that decides which messages appear: Ink lays
// children out top-down and a vertical clip cuts off whatever extends past
// the *bottom* of the box. Messages render oldest-first/newest-last, so an
// unwindowed list clipped this way would keep the oldest messages and cut
// off the newest -- backwards from what a conversation feed wants. The
// `windowToHeight` slice above is what actually keeps the newest messages
// on screen and drops the oldest; the clip here only guards against this
// estimate under-counting by a line or two at the very bottom edge.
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
