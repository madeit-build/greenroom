import type { RoomState } from "./room.js";
import { nextUnreadThreadId } from "./unread.js";

export interface Chord {
  key: string;
  label: string;
}

// Only chords that would actually do something right now. A hint offering a key
// that does nothing is worse than no hint at all: it teaches a chord and then
// contradicts itself. Same reasoning as unmounting Composer on a decided thread
// rather than leaving it up to fail on submit.
export function availableChords(state: RoomState): Chord[] {
  // Every global chord in RoomView is gated on `modal === "none"`, so while a
  // modal owns the screen there is nothing to advertise. The modals print their
  // own hints.
  if (state.modal !== "none") return [];

  const chords: Chord[] = [
    { key: "^K", label: "threads" },
    { key: "^N", label: "new" },
  ];

  if (nextUnreadThreadId(state.threads, state.activeThreadId, state.readCounts)) {
    chords.push({ key: "^U", label: "unread" });
  }

  if (!state.activeThreadId) return chords;

  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  if (!activeThread?.decision_message_id) {
    chords.push({ key: "^R", label: "decide" });
  }

  chords.push({ key: "PgUp", label: "scroll" });
  if (state.scrollOffset > 0) {
    chords.push({ key: "^B", label: "newest" });
  }

  return chords;
}
