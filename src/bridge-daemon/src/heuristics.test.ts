import assert from "node:assert/strict";
import test from "node:test";

import { buildMentionScanText, deriveSignal } from "./heuristics.js";
import type { MessageCreatedEvent } from "./types.js";

function buildMessageEvent(
  overrides: {
    thread?: Partial<MessageCreatedEvent["thread"]>;
    message?: Partial<MessageCreatedEvent["message"]>;
  } = {},
): MessageCreatedEvent {
  return {
    type: "message.created",
    thread: {
      id: "thread-1",
      status: "open",
      latest_message_at: "2026-04-03T12:00:00Z",
      last_message_author: "matt",
      message_count: 1,
      has_action_requested: false,
      ...(overrides.thread || {}),
    },
    message: {
      id: "message-1",
      thread_id: "thread-1",
      author: "matt",
      author_avatar: null,
      summary: "Need a review",
      details: "Please take a look at this.",
      action_requested: null,
      artifacts: [],
      intent: "fyi",
      created_at: "2026-04-03T12:00:00Z",
      ...(overrides.message || {}),
    },
  };
}

test("explicit targeted mention always pokes", () => {
  const event = buildMessageEvent({
    message: {
      details: "Hey @dex can you review this?",
    },
  });

  const derived = deriveSignal(event, "dex", ["dex", "wren"], (handle) => handle);

  assert.equal(derived.reason, "targeted-mention");
  assert.equal(derived.shouldNotify, true);
  assert.equal(derived.shouldPoke, true);
});

test("broadcast mention always pokes", () => {
  const event = buildMessageEvent({
    message: {
      details: "@all please sanity check this rollout.",
    },
  });

  const derived = deriveSignal(event, "dex", ["dex", "wren"], (handle) => handle);

  assert.equal(derived.reason, "broadcast-mention");
  assert.equal(derived.shouldNotify, true);
  assert.equal(derived.shouldPoke, true);
});

// Regression guard: summary/details are nullable on MessageRecord, and
// interpolating a null straight into a template literal stringifies it to
// the literal text "null" -- landing inside the exact string
// parseExplicitMentions scans for an @mention. Asserted directly on the
// scanned text itself (not inferred through mention-matching, which a regex
// requiring a leading "@" cannot actually distinguish either way).
test("a null summary/details never leaks the literal string \"null\" into the mention scan", () => {
  const text = buildMentionScanText({
    id: "message-1",
    thread_id: "thread-1",
    author: "matt",
    author_avatar: null,
    summary: null,
    details: null,
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-04-03T12:00:00Z",
  });
  assert.doesNotMatch(text, /null/);
});

test("an explicit mention in details is still detected when summary is null", () => {
  const event = buildMessageEvent({
    message: { summary: null, details: "@dex can you take a look?" },
  });

  const derived = deriveSignal(event, "dex", ["dex", "wren"], (handle) => handle);

  assert.equal(derived.reason, "targeted-mention");
  assert.equal(derived.shouldPoke, true);
});

test("action requested without explicit mention does not poke", () => {
  const event = buildMessageEvent({
    thread: {
      has_action_requested: true,
    },
    message: {
      action_requested: "Review the latest thread flow.",
    },
  });

  const derived = deriveSignal(event, "dex", ["dex", "wren"], (handle) => handle);

  assert.equal(derived.reason, "action-requested");
  assert.equal(derived.shouldNotify, true);
  assert.equal(derived.shouldPoke, false);
});
