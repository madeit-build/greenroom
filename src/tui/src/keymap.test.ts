import { expect, test } from "vitest";
import type { RoomState } from "./room.js";
import type { ThreadRecord } from "@greenroom/client";

import { availableChords } from "./keymap.js";

function thread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "t-1", topic: "port conflict", summary: "", created_by: "h-me", repo: null, branch: null,
    tags: [], status: "open", created_at: "now", updated_at: "now", latest_message_at: null,
    last_message_author: null, last_message_author_handle: null, message_count: 0,
    has_action_requested: false, latest_message_mentions: [], latest_message_has_broadcast: false,
    parent_thread_id: null, source_message_id: null, resolved_at: null, resolution_note: null,
    decision_message_id: null, decided_by: null,
    ...overrides,
  };
}

function state(overrides: Partial<RoomState> = {}): RoomState {
  return {
    status: "connected",
    presence: [],
    threads: [],
    activeThreadId: null,
    messages: [],
    error: null,
    identities: [],
    pending: false,
    modal: "none",
    readCounts: {},
    scrollOffset: 0,
    unresolvedMentions: [],
    ...overrides,
  };
}

function labels(chords: { key: string; label: string }[]): string[] {
  return chords.map((chord) => chord.key);
}

test("always offers the thread picker and a new thread", () => {
  expect(labels(availableChords(state()))).toEqual(expect.arrayContaining(["^K", "^N"]));
});

// A hint that offers a key doing nothing is worse than no hint: it teaches a chord
// and then contradicts itself. Same reasoning as unmounting Composer on a decided
// thread rather than letting a submit fail.
test("offers the unread jump only when something is actually unread", () => {
  const withUnread = state({
    threads: [thread({ id: "t-1" }), thread({ id: "t-2", message_count: 3 })],
    activeThreadId: "t-1",
  });
  expect(labels(availableChords(withUnread))).toContain("^U");

  const allRead = state({
    threads: [thread({ id: "t-1" }), thread({ id: "t-2", message_count: 3 })],
    activeThreadId: "t-1",
    readCounts: { "t-2": 3 },
  });
  expect(labels(availableChords(allRead))).not.toContain("^U");
});

test("offers decide only inside an open, undecided thread", () => {
  const undecided = state({ threads: [thread({ id: "t-1" })], activeThreadId: "t-1" });
  expect(labels(availableChords(undecided))).toContain("^R");

  const decided = state({
    threads: [thread({ id: "t-1", decision_message_id: "m-9" })],
    activeThreadId: "t-1",
  });
  expect(labels(availableChords(decided))).not.toContain("^R");

  expect(labels(availableChords(state()))).not.toContain("^R");
});

test("offers the scroll keys only with a thread open", () => {
  const open = state({ threads: [thread({ id: "t-1" })], activeThreadId: "t-1" });
  expect(labels(availableChords(open))).toContain("PgUp");

  expect(labels(availableChords(state()))).not.toContain("PgUp");
});

// Every global chord is gated on `modal === "none"` in RoomView, so advertising
// them while a modal owns the screen would advertise keys that are switched off.
// The modals print their own hints.
test("offers nothing while a modal owns the screen", () => {
  const picking = state({
    modal: "threadPicker",
    threads: [thread({ id: "t-1" })],
    activeThreadId: "t-1",
  });
  expect(availableChords(picking)).toEqual([]);
});
