import { useState } from "react";
import { Box, Text, useInput } from "ink";

import type { ThreadRecord } from "@greenroom/client";

export interface ThreadOverlayProps {
  threads: ThreadRecord[];
  // Not in the brief's literal `<ThreadOverlay threads onPick onDismiss />`
  // line, but both are needed for the two things the brief itself asks this
  // component to do -- highlight the thread already open, and mark unread
  // ones -- without reaching into a store this component has no reference
  // to. Same reasoning as RoomState.identities' own module comment: the
  // brief is a floor, not a ceiling.
  activeThreadId: string | null;
  readCounts: Record<string, number>;
  onPick(threadId: string): void;
  onDismiss(): void;
}

// A thread never counts as unread while it's the one already on screen --
// otherwise a message that streams in live, in the thread you're actively
// looking at, would flip its own row to "unread" the instant you switch
// away, even though you watched it arrive. See RoomState.readCounts' own
// comment for the honest limits of this signal: session-local, grounded
// only in ThreadRecord.message_count, not the server's real per-agent
// cursor (which this client can write but never read back).
function isUnread(thread: ThreadRecord, activeThreadId: string | null, readCounts: Record<string, number>): boolean {
  if (thread.id === activeThreadId) return false;
  return thread.message_count > (readCounts[thread.id] ?? 0);
}

// SELECTION index lives here as plain useState, deliberately NOT on
// RoomState next to `modal` -- it means nothing to anything other than this
// component's own render, the same way Composer's `focusedIndex` (Task 10)
// never left Composer either. RoomView fully unmounts this component when
// `state.modal` moves off "threadPicker" (see App.tsx: the overlay replaces
// Feed+Composer rather than sitting beside them, so there is nowhere to
// render both at once anyway) and mounts a fresh instance when it reopens,
// so a plain useState here already resets to the first thread on every open
// -- no explicit reset code needed, same trick RoomView's
// `composerGeneration` key uses for Composer.
export function ThreadOverlay({ threads, activeThreadId, readCounts, onPick, onDismiss }: ThreadOverlayProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const boundedIndex = threads.length === 0 ? 0 : Math.min(selectedIndex, threads.length - 1);

  useInput((_input, key) => {
    if (key.escape) {
      onDismiss();
      return;
    }
    // Nothing to move a selection through or pick -- Esc above is still
    // live, everything else is a no-op rather than indexing into `[]`.
    if (threads.length === 0) return;

    if (key.downArrow) {
      setSelectedIndex((index) => (index + 1) % threads.length);
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((index) => (index - 1 + threads.length) % threads.length);
      return;
    }
    if (key.return) {
      onPick(threads[boundedIndex].id);
      return;
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold>Threads</Text>
      {threads.length === 0 ? (
        <Text dimColor>No threads yet.</Text>
      ) : (
        threads.map((thread, index) => {
          const focused = index === boundedIndex;
          const unread = isUnread(thread, activeThreadId, readCounts);
          return (
            <Box key={thread.id}>
              <Text color={focused ? "cyan" : undefined}>{focused ? "> " : "  "}</Text>
              <Text>{thread.status === "resolved" ? "✔ " : "○ "}</Text>
              <Text color={unread ? "green" : undefined} bold={unread || focused}>
                {unread ? "● " : "  "}
                {thread.topic}
              </Text>
              {thread.id === activeThreadId ? <Text dimColor> (current)</Text> : null}
            </Box>
          );
        })
      )}
      <Text dimColor>up/down select · Enter open · Esc close</Text>
    </Box>
  );
}
