import { useState } from "react";
import { Box, Text, useInput } from "ink";

import type { ThreadRecord } from "@greenroom/client";

import { unreadCount } from "../unread.js";

export interface ThreadOverlayProps {
  threads: ThreadRecord[];
  activeThreadId: string | null;
  readCounts: Record<string, number>;
  onPick(threadId: string): void;
  onDismiss(): void;
}

function unreadFor(thread: ThreadRecord, activeThreadId: string | null, readCounts: Record<string, number>): number {
  // The thread on screen is never unread by definition, whatever the counts say.
  if (thread.id === activeThreadId) return 0;
  return unreadCount(thread, readCounts);
}

// Ink has no z-index, so opening this overlay unmounts Feed and Composer
// instead of layering on top of them. That remount is what makes plain useState
// re-run the initializer below on every open, so the selection starts on the
// thread you are actually in rather than wherever it was left.
export function ThreadOverlay({ threads, activeThreadId, readCounts, onPick, onDismiss }: ThreadOverlayProps) {
  const [selectedIndex, setSelectedIndex] = useState(() => {
    const activeIndex = threads.findIndex((thread) => thread.id === activeThreadId);
    return activeIndex === -1 ? 0 : activeIndex;
  });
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
          const unread = unreadFor(thread, activeThreadId, readCounts);
          return (
            <Box key={thread.id}>
              <Text color={focused ? "cyan" : undefined}>{focused ? "> " : "  "}</Text>
              <Text>{thread.status === "resolved" ? "✔ " : "○ "}</Text>
              <Text color={unread > 0 ? "green" : undefined} bold={unread > 0 || focused}>
                {/* The count, not just a dot: "something happened" does not tell you
                    whether it is worth switching to, and "● 14" does. */}
                {unread > 0 ? `● ${unread} ` : "  "}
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
