import { Box, Text } from "ink";

import type { MessageRecord } from "@greenroom/client";

import { authorshipNote, type AuthorshipNote } from "../authorship.js";
import { intentMarker } from "../intent.js";
import { clampOffset } from "../scrollback.js";

export interface FeedProps {
  messages: MessageRecord[];
  height: number;
  // How many messages back from the newest the window's bottom edge sits.
  // Omitted or 0 follows the live tail.
  offset?: number;
  resolveName: (handle: string) => string;
  // The roster itself rather than a resolver: `resolveName` falls back to
  // returning its input when a handle is unknown, which makes "resolved" and
  // "not in the roster" indistinguishable. Telling those apart is the whole
  // job here. Required rather than defaulted, so a caller that forgets it
  // fails to compile instead of silently losing the warning.
  identities: ReadonlyArray<{ handle: string; display_name: string }>;
}


function markerColor(intent: string): "cyan" | "green" | "yellow" | undefined {
  if (intent === "question") return "cyan";
  if (intent === "answer") return "green";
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
export function windowToHeight(messages: MessageRecord[], height: number, offset = 0): MessageRecord[] {
  const end = messages.length - clampOffset(offset, messages.length);
  const windowed: MessageRecord[] = [];
  let used = 0;
  for (let index = end - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    const rows = estimatedRows(candidate);
    if (windowed.length > 0 && used + rows > height) break;
    windowed.unshift(candidate);
    used += rows;
  }
  return windowed;
}

function authorshipText(note: AuthorshipNote): string {
  if (note.kind === "renamed") return ` · now ${note.currentName}`;
  return note.currentName
    ? ` ⚠ different identity — now ${note.currentName}`
    : " ⚠ different identity";
}

interface MessageRowProps {
  message: MessageRecord;
  resolveName: (handle: string) => string;
  identities: ReadonlyArray<{ handle: string; display_name: string }>;
}

function MessageRow({ message, resolveName, identities }: MessageRowProps) {
  const { caption, body } = bodyFor(message);
  const action = (message.action_requested ?? "").trim();
  const note = authorshipNote(message.author, message.author_handle, identities);
  return (
    <Box flexDirection="column">
      <Text>
        <Text color={markerColor(message.intent)}>{intentMarker(message.intent)} </Text>
        <Text bold>{resolveName(message.author)}</Text>
        {note ? (
          <Text
            dimColor={note.kind === "renamed"}
            color={note.kind === "reused" ? "yellow" : undefined}
          >
            {authorshipText(note)}
          </Text>
        ) : null}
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
export function Feed({ messages, height, offset = 0, resolveName, identities }: FeedProps) {
  const hiddenNewer = clampOffset(offset, messages.length);
  // The indicator costs a row, so it comes out of the window's budget rather
  // than pushing the oldest visible message off the bottom of the pane.
  const budget = hiddenNewer > 0 ? Math.max(1, height - 1) : height;
  const windowed = windowToHeight(messages, budget, hiddenNewer);
  return (
    <Box flexDirection="column" height={height} overflowY="hidden">
      {windowed.length === 0 ? (
        <Text dimColor>No messages yet.</Text>
      ) : (
        windowed.map((message) => (
          <MessageRow
            key={message.id}
            message={message}
            resolveName={resolveName}
            identities={identities}
          />
        ))
      )}
      {hiddenNewer > 0 ? (
        <Text color="cyan">
          {`↓ ${hiddenNewer} newer `}
          <Text dimColor>· PgDn/PgUp scroll · Ctrl-B newest</Text>
        </Text>
      ) : null}
    </Box>
  );
}
