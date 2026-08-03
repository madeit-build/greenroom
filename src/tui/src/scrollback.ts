// Scrollback is measured as a count of messages back from the newest, never as
// an index into the feed. That choice is what makes it survive the store's
// 200-message trim: dropping messages off the front leaves an anchored
// message's distance from the end unchanged, so a human reading history never
// has the view shift under them when an old message ages out.

// Shared by the store and the feed so both agree on what an out-of-range
// offset means. Scrolling past the oldest message still leaves it on screen:
// an empty window renders as "No messages yet." on a thread that plainly has
// messages.
export function clampOffset(offset: number, messageCount: number): number {
  if (messageCount === 0) return 0;
  // A non-finite offset would otherwise poison the window arithmetic into NaN
  // and blank the feed entirely, which is a far worse failure than ignoring it.
  if (!Number.isFinite(offset)) return 0;
  return Math.min(Math.max(0, Math.trunc(offset)), messageCount - 1);
}
