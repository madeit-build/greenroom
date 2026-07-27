import { describe, expect, test } from "vitest";
import type { MessageRecord, ThreadRecord } from "@/types";
import {
  decisionLensSummary,
  isArtifactMessage,
  isDecisionMessage,
  isHandoffMessage,
  isOpenAskMessage,
  lensMessages,
  messageIntentChips,
  normalizedArtifacts,
  workflowSignal,
} from "./selectors";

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

  test("adds an action-requested chip when action_requested is set", () => {
    const message = makeMessage({ action_requested: "ship it" });
    const chips = messageIntentChips(message, []);
    expect(chips).toEqual([{ key: "action-requested", label: "action requested", tone: "action" }]);
  });

  test("returns no chips for a plain message", () => {
    expect(messageIntentChips(makeMessage(), ["wren"])).toEqual([]);
  });
});

describe("message classifiers", () => {
  test("isDecisionMessage requires a meaningful summary plus length/artifact signal", () => {
    expect(isDecisionMessage(makeMessage({ summary: "No summary" }))).toBe(false);
    expect(isDecisionMessage(makeMessage({ summary: "short" }))).toBe(false);
    expect(isDecisionMessage(makeMessage({ summary: "a".repeat(40) }))).toBe(true);
    expect(isDecisionMessage(makeMessage({ summary: "ok", artifacts: ["x"] }))).toBe(true);
  });

  test("isOpenAskMessage checks action_requested", () => {
    expect(isOpenAskMessage(makeMessage())).toBe(false);
    expect(isOpenAskMessage(makeMessage({ action_requested: "  " }))).toBe(false);
    expect(isOpenAskMessage(makeMessage({ action_requested: "please check" }))).toBe(true);
  });

  test("isArtifactMessage checks artifacts length", () => {
    expect(isArtifactMessage(makeMessage())).toBe(false);
    expect(isArtifactMessage(makeMessage({ artifacts: ["a"] }))).toBe(true);
  });

  test("isHandoffMessage checks handoff language", () => {
    expect(isHandoffMessage(makeMessage())).toBe(false);
    expect(isHandoffMessage(makeMessage({ summary: "Created follow-up thread: X" }))).toBe(true);
    expect(isHandoffMessage(makeMessage({ details: "please take it from here" }))).toBe(true);
  });
});

describe("lensMessages", () => {
  const decision = makeMessage({ id: "d1", summary: "a".repeat(40), created_at: "2026-07-18T09:00:00.000Z" });
  const ask = makeMessage({ id: "a1", action_requested: "check this", created_at: "2026-07-18T09:30:00.000Z" });
  const plain = makeMessage({ id: "p1", summary: "hi", created_at: "2026-07-18T09:45:00.000Z" });
  const messages = [plain, decision, ask];

  test("'all' returns every message unfiltered", () => {
    expect(lensMessages(messages, "all")).toEqual(messages);
  });

  test("'decisions' filters to decision-shaped messages", () => {
    expect(lensMessages(messages, "decisions")).toEqual([decision]);
  });

  test("'open-asks' filters to messages with an action requested", () => {
    expect(lensMessages(messages, "open-asks")).toEqual([ask]);
  });
});

describe("decisionLensSummary", () => {
  test("singularizes the count label for exactly one", () => {
    expect(decisionLensSummary("decisions", 1).countLabel).toBe("1 decision");
    expect(decisionLensSummary("decisions", 2).countLabel).toBe("2 decisions");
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
    expect(workflowSignal(thread, "wren")).toEqual({ label: "resolved", tone: "muted" });
  });

  test("an open thread with an action requested by someone else needs my input", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "dex" });
    expect(workflowSignal(thread, "wren")).toEqual({ label: "needs my input", tone: "mine" });
  });

  test("an open thread with an action requested by me needs follow-up", () => {
    const thread = makeThread({ has_action_requested: true, last_message_author: "wren" });
    expect(workflowSignal(thread, "wren")).toEqual({ label: "needs follow-up", tone: "theirs" });
  });

  test("an open thread last touched by me with no ask is with others", () => {
    const thread = makeThread({ last_message_author: "wren" });
    expect(workflowSignal(thread, "wren")).toEqual({ label: "with others", tone: "muted" });
  });

  test("otherwise active", () => {
    const thread = makeThread({ last_message_author: "dex" });
    expect(workflowSignal(thread, "wren")).toEqual({ label: "active", tone: "muted" });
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
