import { describe, expect, test } from "vitest";
import type { MessageRecord, ThreadRecord } from "@/types";
import {
  decisionLensSummary,
  firstLine,
  intentBadge,
  isArtifactMessage,
  isOpenAskMessage,
  lensMessages,
  messageIntentChips,
  normalizedArtifacts,
  workflowSignal,
} from "./selectors";

const AGT_WREN = "agt_wren0000000000";
const AGT_DEX = "agt_dex00000000000";

function makeMessage(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m1",
    thread_id: "t1",
    author: "wren",
    author_avatar: null,
    summary: "did a thing",
    details: null,
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-07-18T10:00:00.000Z",
    ...overrides,
  };
}

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "t1",
    topic: "Fix the bug",
    summary: "It broke",
    created_by: "wren",
    repo: "agent-collab",
    branch: "main",
    tags: [],
    status: "open",
    created_at: "2026-07-18T09:00:00.000Z",
    updated_at: "2026-07-18T09:00:00.000Z",
    latest_message_at: "2026-07-18T10:00:00.000Z",
    last_message_author: "wren",
    last_message_author_handle: AGT_WREN,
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

describe("messageIntentChips", () => {
  test("adds a targeted chip for a mentioned handle", () => {
    const message = makeMessage({ summary: "please review @wren" });
    const chips = messageIntentChips(message, ["wren", "dex"]);
    expect(chips).toEqual([{ key: "@wren", label: "@wren", tone: "targeted" }]);
  });

  test("adds a broadcast chip for @all", () => {
    const message = makeMessage({ summary: "@all please look" });
    const chips = messageIntentChips(message, ["wren"]);
    expect(chips).toEqual([{ key: "@all", label: "@all", tone: "broadcast" }]);
  });

  test("action requested is no longer a mention chip", () => {
    const chips = messageIntentChips(
      makeMessage({ action_requested: "please review", details: "body" }),
      [],
    );
    expect(chips.find((c) => c.key === "action-requested")).toBeUndefined();
  });

  test("returns no chips for a plain message", () => {
    expect(messageIntentChips(makeMessage(), ["wren"])).toEqual([]);
  });
});

describe("intentBadge", () => {
  test("fyi gets no badge", () => {
    expect(intentBadge("fyi")).toBeNull();
  });

  test("question, answer and handoff each get a badge", () => {
    expect(intentBadge("question")).toEqual({ label: "question", tone: "question" });
    expect(intentBadge("answer")).toEqual({ label: "answer", tone: "answer" });
    expect(intentBadge("handoff")).toEqual({ label: "handoff", tone: "handoff" });
  });

  test("an unrecognised intent is treated as fyi", () => {
    expect(intentBadge("nonsense" as never)).toBeNull();
  });
});

describe("message classifiers", () => {
  test("isOpenAskMessage checks action_requested", () => {
    expect(isOpenAskMessage(makeMessage())).toBe(false);
    expect(isOpenAskMessage(makeMessage({ action_requested: "  " }))).toBe(false);
    expect(isOpenAskMessage(makeMessage({ action_requested: "please check" }))).toBe(true);
  });

  test("isArtifactMessage checks artifacts length", () => {
    expect(isArtifactMessage(makeMessage())).toBe(false);
    expect(isArtifactMessage(makeMessage({ artifacts: ["a"] }))).toBe(true);
  });
});

describe("lensMessages", () => {
  const other = makeMessage({ id: "d1", summary: "a".repeat(40), created_at: "2026-07-18T09:00:00.000Z" });
  const ask = makeMessage({ id: "a1", action_requested: "check this", created_at: "2026-07-18T09:30:00.000Z" });
  const plain = makeMessage({ id: "p1", summary: "hi", created_at: "2026-07-18T09:45:00.000Z" });
  const messages = [plain, other, ask];

  test("'all' returns every message unfiltered", () => {
    expect(lensMessages(messages, "all")).toEqual(messages);
  });

  test("'open-asks' filters to messages with an action requested", () => {
    expect(lensMessages(messages, "open-asks")).toEqual([ask]);
  });
});

describe("decisionLensSummary", () => {
  test("singularizes the count label for exactly one", () => {
    expect(decisionLensSummary("open-asks", 1).countLabel).toBe("1 open ask");
    expect(decisionLensSummary("open-asks", 2).countLabel).toBe("2 open asks");
  });

  test("'all' lens summary", () => {
    const summary = decisionLensSummary("all", 3);
    expect(summary.key).toBe("all");
    expect(summary.countLabel).toBe("3 messages");
  });
});

describe("workflowSignal", () => {
  test("resolved threads are muted regardless of actor", () => {
    const thread = makeThread({ status: "resolved" });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "resolved", tone: "muted" });
  });

  test("an open thread with an action requested by someone else needs my input", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author_handle: AGT_DEX });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("an open thread with an action requested by me needs follow-up", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author_handle: AGT_WREN });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("an open thread last touched by me with no ask is with others", () => {
    const thread = makeThread({ last_message_author_handle: AGT_WREN });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "with others", tone: "muted" });
  });

  test("otherwise active", () => {
    const thread = makeThread({ last_message_author_handle: AGT_DEX });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "active", tone: "muted" });
  });

  test("a matching display-name snapshot with a different handle is not treated as mine", () => {
    // last_message_author says "wren" (the current user's display name), but
    // the handle says someone else authored it — the display name must not
    // leak into this comparison.
    const thread = makeThread({
      has_action_requested: true,
      last_message_author: "wren",
      last_message_author_handle: AGT_DEX,
    });
    expect(workflowSignal(thread, AGT_WREN)).toEqual({ label: "needs my input", tone: "mine" });
  });
});

describe("normalizedArtifacts", () => {
  test("splits a comma-separated string, trims, and drops blanks", () => {
    expect(normalizedArtifacts(" a, b ,, c")).toEqual(["a", "b", "c"]);
  });

  test("returns an empty array for a blank string", () => {
    expect(normalizedArtifacts("")).toEqual([]);
  });
});

// Mirrors tests/test_composer_intent.py's coverage of summaries.first_line
// so the frontend and backend derivations stay provably in sync.
describe("firstLine", () => {
  test("takes the first non-empty line, trimmed", () => {
    expect(firstLine("\n\n  Ship the fix  \nmore body")).toBe("Ship the fix");
  });

  test("is null for nothing", () => {
    expect(firstLine(null)).toBeNull();
    expect(firstLine(undefined)).toBeNull();
    expect(firstLine("")).toBeNull();
    expect(firstLine("   \n  \n ")).toBeNull();
  });

  test("caps a long line at 120 characters including a single trailing ellipsis", () => {
    const line = "x".repeat(400);
    const result = firstLine(line);
    expect(result).not.toBeNull();
    expect(result?.length).toBe(120);
    expect(result?.endsWith("…")).toBe(true);
  });
});
