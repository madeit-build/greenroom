import { useState } from "react";
import { Box, Text, useInput } from "ink";

import type { ThreadRecord } from "@greenroom/client";

export interface ThreadOverlayProps {
  threads: ThreadRecord[];
  activeThreadId: string | null;
  readCounts: Record<string, number>;
  onPick(threadId: string): void;
  onDismiss(): void;
}

function isUnread(thread: ThreadRecord, activeThreadId: string | null, readCounts: Record<string, number>): boolean {
  if (thread.id === activeThreadId) return false;
  return thread.message_count > (readCounts[thread.id] ?? 0);
}

// Ink has no z-index, so opening this overlay unmounts Feed and Composer
// instead of layering on top of them. That remount is why plain useState
// here already resets to the first thread on every open.
export function ThreadOverlay({ threads, activeThreadId, readCounts, onPick, onDismiss }: ThreadOverlayProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const boundedIndex = threads.length === 0 ? 0 : Math.min(selectedIndex, threads.length - 1);

  useInput((_input, key) => {
    if (key.escape) {
      onDismiss();
      return;
    }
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
