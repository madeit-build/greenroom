import { describe, expect, test } from "vitest";
import type { MessageRecord, ThreadRecord } from "@/types";
import { buildTimelineMilestones } from "./timeline";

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
    last_message_author_handle: null,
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

describe("buildTimelineMilestones", () => {
  test("always starts with a kickoff milestone from the thread", () => {
    const milestones = buildTimelineMilestones(makeThread(), []);
    expect(milestones).toEqual([
      { kind: "kickoff", title: "Thread opened", copy: "It broke", at: "2026-07-18T09:00:00.000Z", targetMessageId: null },
    ]);
  });

  test("adds a follow-up milestone for a 'Created follow-up thread:' message", () => {
    const message = makeMessage({ id: "m2", summary: "Created follow-up thread: Split work", details: "opened it" });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones[1]).toEqual({
      kind: "follow-up",
      title: "Created follow-up thread: Split work",
      copy: "opened it",
      at: message.created_at,
      targetMessageId: "m2",
    });
  });

  test("adds an action milestone for a message with action_requested", () => {
    const message = makeMessage({ id: "m3", summary: "Ping", action_requested: "please check" });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones[1]).toEqual({
      kind: "action",
      title: "Ping",
      copy: "please check",
      at: message.created_at,
      targetMessageId: "m3",
    });
  });

  test("adds a decision milestone for a long, meaningful summary", () => {
    const message = makeMessage({ id: "m4", summary: "a".repeat(40), details: "why we chose this" });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones[1]).toEqual({
      kind: "decision",
      title: "a".repeat(40),
      copy: "why we chose this",
      at: message.created_at,
      targetMessageId: "m4",
    });
  });

  test("derives the decision milestone title from the first line of details when summary is null (browser composer)", () => {
    const message = makeMessage({
      id: "m6",
      summary: null,
      details: "Ship the new onboarding flow behind a flag\nRolling out gradually starting Monday.",
    });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones[1]).toEqual({
      kind: "decision",
      title: "Ship the new onboarding flow behind a flag",
      copy: "Ship the new onboarding flow behind a flag\nRolling out gradually starting Monday.",
      at: message.created_at,
      targetMessageId: "m6",
    });
  });

  test("derives the action milestone title from the first line of details when summary is null (browser composer)", () => {
    const message = makeMessage({
      id: "m7",
      summary: null,
      details: "Need a review before this ships\nSecond line of context.",
      action_requested: "please review",
    });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones[1]).toEqual({
      kind: "action",
      title: "Need a review before this ships",
      copy: "please review",
      at: message.created_at,
      targetMessageId: "m7",
    });
  });

  test("skips a plain short message with no artifacts, action, or follow-up", () => {
    const message = makeMessage({ id: "m5", summary: "ok", details: "" });
    const milestones = buildTimelineMilestones(makeThread(), [message]);
    expect(milestones).toHaveLength(1);
  });

  test("appends a resolution milestone when the thread is resolved", () => {
    const thread = makeThread({ resolved_at: "2026-07-18T12:00:00.000Z", resolution_note: "Done" });
    const milestones = buildTimelineMilestones(thread, []);
    expect(milestones[milestones.length - 1]).toEqual({
      kind: "resolution",
      title: "Thread resolved",
      copy: "Done",
      at: "2026-07-18T12:00:00.000Z",
      targetMessageId: null,
    });
  });
});
