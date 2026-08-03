import type { ThreadRecord } from "@greenroom/client";

// Unread is derived from RoomState.readCounts, which is a session-only snapshot
// rather than the server's read cursor - there is no GET for that. So these
// counts answer "what has arrived since I last looked, this run", not "what have
// I never seen on any client".

export function unreadCount(thread: ThreadRecord, readCounts: Record<string, number>): number {
  // Clamped at zero because a read count can outrun message_count: openThread
  // snapshots the count it knew at the time, and the thread can later be
  // refetched smaller. A negative would render as "● -2".
  return Math.max(0, thread.message_count - (readCounts[thread.id] ?? 0));
}

// Walks forward from the active thread, wrapping, so repeated presses tour the
// unread threads in list order rather than bouncing between the same two.
export function nextUnreadThreadId(
  threads: ThreadRecord[],
  activeThreadId: string | null,
  readCounts: Record<string, number>
): string | null {
  if (threads.length === 0) return null;
  const activeIndex = threads.findIndex((thread) => thread.id === activeThreadId);
  // Nothing open yet means "next" has no anchor, so the search starts at the top.
  const start = activeIndex === -1 ? 0 : activeIndex + 1;
  for (let step = 0; step < threads.length; step += 1) {
    const candidate = threads[(start + step) % threads.length];
    // The thread already on screen is never "next", even when it has unread
    // messages: jumping to where you already are reads as a broken key.
    if (candidate.id === activeThreadId) continue;
    if (unreadCount(candidate, readCounts) > 0) return candidate.id;
  }
  return null;
}
