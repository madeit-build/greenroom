import { expect, test } from "vitest";
import type { ThreadRecord } from "@greenroom/client";

import { nextUnreadThreadId, unreadCount } from "./unread.js";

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

test("unreadCount is the messages arrived since this session last looked", () => {
  expect(unreadCount(thread({ id: "t-1", message_count: 7 }), { "t-1": 2 })).toBe(5);
});

test("unreadCount treats a thread this session never opened as fully unread", () => {
  expect(unreadCount(thread({ id: "t-1", message_count: 3 }), {})).toBe(3);
});

// A readCount can outrun message_count: openThread snapshots the count it knew, and a
// thread can then be trimmed or refetched smaller. Reporting negative unread would
// render as "● -2".
test("unreadCount never goes negative when the read count runs ahead", () => {
  expect(unreadCount(thread({ id: "t-1", message_count: 1 }), { "t-1": 4 })).toBe(0);
});

test("nextUnreadThreadId finds the next unread thread after the active one", () => {
  const threads = [
    thread({ id: "t-1", message_count: 5 }),
    thread({ id: "t-2", message_count: 0 }),
    thread({ id: "t-3", message_count: 4 }),
  ];
  expect(nextUnreadThreadId(threads, "t-1", {})).toBe("t-3");
});

test("nextUnreadThreadId wraps past the end of the list", () => {
  const threads = [
    thread({ id: "t-1", message_count: 5 }),
    thread({ id: "t-2", message_count: 0 }),
    thread({ id: "t-3", message_count: 0 }),
  ];
  expect(nextUnreadThreadId(threads, "t-3", {})).toBe("t-1");
});

// Otherwise the key would appear to do nothing on the one thread you are already
// reading, which reads as a broken key rather than as "you are up to date".
test("nextUnreadThreadId skips the active thread even when it has unread messages", () => {
  const threads = [
    thread({ id: "t-1", message_count: 5 }),
    thread({ id: "t-2", message_count: 9 }),
  ];
  expect(nextUnreadThreadId(threads, "t-2", { "t-1": 5 })).toBe(null);
});

test("nextUnreadThreadId returns null when nothing is unread", () => {
  const threads = [
    thread({ id: "t-1", message_count: 2 }),
    thread({ id: "t-2", message_count: 2 }),
  ];
  expect(nextUnreadThreadId(threads, "t-1", { "t-1": 2, "t-2": 2 })).toBe(null);
});

// With nothing open yet, "next" has no anchor to count from, so the search starts
// at the top of the list rather than returning nothing.
test("nextUnreadThreadId starts from the top when no thread is active", () => {
  const threads = [
    thread({ id: "t-1", message_count: 0 }),
    thread({ id: "t-2", message_count: 3 }),
  ];
  expect(nextUnreadThreadId(threads, null, {})).toBe("t-2");
});

test("nextUnreadThreadId handles an empty thread list", () => {
  expect(nextUnreadThreadId([], null, {})).toBe(null);
});
