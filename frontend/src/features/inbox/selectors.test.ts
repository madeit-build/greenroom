import { describe, expect, test } from "vitest";
import { filteredThreads, mentionBadges, workflowSignal } from "./selectors";
import type { ThreadRecord } from "@/types";

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "T1",
    topic: "Investigate flaky test",
    summary: "Something is flaky",
    created_by: "wren",
    repo: "agent-collab",
    branch: "main",
    tags: [],
    status: "open",
    created_at: "2026-07-18T00:00:00Z",
    updated_at: "2026-07-18T00:00:00Z",
    latest_message_at: "2026-07-18T00:00:00Z",
    last_message_author: "wren",
    message_count: 1,
    has_action_requested: false,
    latest_message_mentions: [],
    latest_message_has_broadcast: false,
    parent_thread_id: null,
    source_message_id: null,
    resolved_at: null,
    resolution_note: null,
    decision_message_id: null,
    decided_by: null,
    ...overrides,
  };
}

describe("workflowSignal", () => {
  test("resolved thread is always tone muted, label resolved", () => {
    const thread = makeThread({ status: "resolved" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "resolved", tone: "muted" });
  });

  test("open thread with action requested by someone else needs my input", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "wren" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("open thread with action requested by me needs follow-up from them", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "dex" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("open thread with action requested and no current agent name is needs follow-up", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "wren" });
    expect(workflowSignal(thread, "")).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("open thread with no action requested, last actor is me, is with others", () => {
    const thread = makeThread({ last_message_author: "dex" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "with others", tone: "muted" });
  });

  test("open thread with no action requested, last actor is someone else, is active", () => {
    const thread = makeThread({ last_message_author: "wren" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "active", tone: "muted" });
  });

  test("falls back to created_by when last_message_author is null", () => {
    const thread = makeThread({ last_message_author: null, created_by: "dex" });
    expect(workflowSignal(thread, "dex")).toEqual({ label: "with others", tone: "muted" });
  });

  test("current agent name comparison is case-insensitive", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "WREN" });
    expect(workflowSignal(thread, "Dex")).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("prefers the handle comparison over display names once both are available", () => {
    // The display-name snapshot says "dex" authored it (stale after a
    // rename), but the handle snapshot says otherwise — the handle wins.
    const thread = makeThread({
      has_action_requested: true,
      last_message_author: "dex",
      last_message_author_handle: "agt_2222222222222222",
    });
    expect(workflowSignal(thread, "dex", "agt_1111111111111111")).toEqual({
      label: "needs my input",
      tone: "mine",
    });
  });

  test("falls back to the display-name comparison when the thread has no handle snapshot yet", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "dex" });
    expect(workflowSignal(thread, "dex", "agt_1111111111111111")).toEqual({
      label: "needs follow-up",
      tone: "theirs",
    });
  });
});

describe("mentionBadges", () => {
  test("broadcast mention produces an @all badge", () => {
    const thread = makeThread({ latest_message_has_broadcast: true });
    expect(mentionBadges(thread, "dex")).toEqual([{ label: "@all", tone: "broadcast" }]);
  });

  test("a mention matching the current agent becomes @you, targeted", () => {
    const thread = makeThread({ latest_message_mentions: ["dex"] });
    expect(mentionBadges(thread, "dex")).toEqual([{ label: "@you", tone: "targeted" }]);
  });

  test("a mention of someone else keeps the handle, tone action", () => {
    const thread = makeThread({ latest_message_mentions: ["wren"] });
    expect(mentionBadges(thread, "dex")).toEqual([{ label: "@wren", tone: "action" }]);
  });

  test("has_action_requested appends an action-requested badge", () => {
    const thread = makeThread({ has_action_requested: true });
    expect(mentionBadges(thread, "dex")).toEqual([{ label: "action requested", tone: "action" }]);
  });

  test("combines broadcast, mentions, and action-requested in order", () => {
    const thread = makeThread({
      latest_message_has_broadcast: true,
      latest_message_mentions: ["dex", "wren"],
      has_action_requested: true,
    });
    expect(mentionBadges(thread, "dex")).toEqual([
      { label: "@all", tone: "broadcast" },
      { label: "@you", tone: "targeted" },
      { label: "@wren", tone: "action" },
      { label: "action requested", tone: "action" },
    ]);
  });

  test("no signals produces an empty array", () => {
    expect(mentionBadges(makeThread(), "dex")).toEqual([]);
  });
});

describe("filteredThreads", () => {
  const older = makeThread({ id: "old", latest_message_at: "2026-07-17T00:00:00Z", updated_at: "2026-07-17T00:00:00Z" });
  const newer = makeThread({ id: "new", latest_message_at: "2026-07-18T00:00:00Z", updated_at: "2026-07-18T00:00:00Z" });

  test("sorts by latest_message_at descending, falling back to updated_at", () => {
    const noLatest = makeThread({ id: "no-latest", latest_message_at: null, updated_at: "2026-07-16T00:00:00Z" });
    const result = filteredThreads([older, newer, noLatest], "recent", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["new", "old", "no-latest"]);
  });

  test("needs-input keeps only open threads where workflowSignal tone is mine", () => {
    const mine = makeThread({ id: "mine", has_action_requested: true, last_message_author: "wren" });
    const theirs = makeThread({ id: "theirs", has_action_requested: true, last_message_author: "dex" });
    const resolvedButMine = makeThread({
      id: "resolved-mine",
      status: "resolved",
      has_action_requested: true,
      last_message_author: "wren",
    });
    const result = filteredThreads([mine, theirs, resolvedButMine], "needs-input", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["mine"]);
  });

  test("pending keeps open threads with an action requested, regardless of actor", () => {
    const pending = makeThread({ id: "pending", has_action_requested: true });
    const notPending = makeThread({ id: "not-pending", has_action_requested: false });
    const resolvedPending = makeThread({ id: "resolved-pending", status: "resolved", has_action_requested: true });
    const result = filteredThreads([pending, notPending, resolvedPending], "pending", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["pending"]);
  });

  test("resolved keeps only resolved threads", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "resolved", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["resolved"]);
  });

  test("archive keeps only resolved threads, same as resolved view", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "archive", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["resolved"]);
  });

  test("recent keeps only open threads", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "recent", "dex");
    expect(result.map((thread) => thread.id)).toEqual(["open"]);
  });
});
