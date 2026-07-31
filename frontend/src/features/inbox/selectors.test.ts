import { describe, expect, test } from "vitest";
import { filteredThreads, mentionBadges, workflowSignal } from "./selectors";
import type { ThreadRecord } from "@/types";

const AGT_WREN = "agt_wren0000000000";
const AGT_DEX = "agt_dex00000000000";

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
    last_message_author_handle: "agt_wren0000000000",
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
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "resolved", tone: "muted" });
  });

  test("open thread with action requested by someone else needs my input", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author_handle: AGT_WREN });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("open thread with action requested by me needs follow-up from them", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author_handle: AGT_DEX });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("open thread with action requested and no current identity handle is needs follow-up", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author_handle: AGT_WREN });
    expect(workflowSignal(thread, null)).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("open thread with no action requested, last actor is me, is with others", () => {
    const thread = makeThread({ last_message_author_handle: AGT_DEX });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "with others", tone: "muted" });
  });

  test("open thread with no action requested, last actor is someone else, is active", () => {
    const thread = makeThread({ last_message_author_handle: AGT_WREN });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "active", tone: "muted" });
  });

  test("a stale display-name snapshot does not affect the comparison — only the handle counts", () => {
    // last_message_author still says "dex" (a display-name snapshot from
    // before a rename), but last_message_author_handle says otherwise; the
    // handle is the only field read, so the display name is irrelevant here.
    const thread = makeThread({
      has_action_requested: true,
      last_message_author: "dex",
      last_message_author_handle: AGT_WREN,
    });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("no handle snapshot on the thread means it is never mine, even if the display name would have matched", () => {
    const thread = makeThread({
      has_action_requested: true,
      last_message_author: "dex",
      last_message_author_handle: null,
    });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("handle comparison is case-exact, not case-folded", () => {
    // Handles are never lowercased server-side (X-Identity-Handle is only
    // .strip()'d) — a differently-cased string is a different identifier,
    // not the same handle typed differently.
    const thread = makeThread({ last_message_author_handle: AGT_DEX.toUpperCase() });
    expect(workflowSignal(thread, AGT_DEX)).toEqual({ label: "active", tone: "muted" });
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
    const result = filteredThreads([older, newer, noLatest], "recent", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["new", "old", "no-latest"]);
  });

  test("needs-input keeps only open threads whose last_message_author_handle is someone else's, needing my input", () => {
    const mine = makeThread({ id: "mine", has_action_requested: true, last_message_author_handle: AGT_WREN });
    const theirs = makeThread({ id: "theirs", has_action_requested: true, last_message_author_handle: AGT_DEX });
    const resolvedButMine = makeThread({
      id: "resolved-mine",
      status: "resolved",
      has_action_requested: true,
      last_message_author_handle: AGT_WREN,
    });
    const result = filteredThreads([mine, theirs, resolvedButMine], "needs-input", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["mine"]);
  });

  test("needs-input ignores last_message_author entirely — a matching display name with a different handle still needs my input", () => {
    // Regression guard for the fallback this filter used to have: the
    // display-name snapshot matches the current agent's name, but the handle
    // says someone else authored it, so this must still count as "mine".
    const staleDisplayName = makeThread({
      id: "stale-name",
      has_action_requested: true,
      last_message_author: "dex",
      last_message_author_handle: AGT_WREN,
    });
    const result = filteredThreads([staleDisplayName], "needs-input", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["stale-name"]);
  });

  test("pending keeps open threads with an action requested, regardless of actor", () => {
    const pending = makeThread({ id: "pending", has_action_requested: true });
    const notPending = makeThread({ id: "not-pending", has_action_requested: false });
    const resolvedPending = makeThread({ id: "resolved-pending", status: "resolved", has_action_requested: true });
    const result = filteredThreads([pending, notPending, resolvedPending], "pending", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["pending"]);
  });

  test("resolved keeps only resolved threads", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "resolved", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["resolved"]);
  });

  test("archive keeps only resolved threads, same as resolved view", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "archive", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["resolved"]);
  });

  test("recent keeps only open threads", () => {
    const open = makeThread({ id: "open", status: "open" });
    const resolved = makeThread({ id: "resolved", status: "resolved" });
    const result = filteredThreads([open, resolved], "recent", AGT_DEX);
    expect(result.map((thread) => thread.id)).toEqual(["open"]);
  });
});
