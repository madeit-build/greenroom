import assert from "node:assert/strict";
import test from "node:test";
import { deriveSignal } from "./heuristics.js";
function buildMessageEvent(overrides = {}) {
    return {
        type: "message.created",
        thread: {
            id: "thread-1",
            topic: "Need a review",
            summary: "Need a review",
            created_by: "matt",
            repo: null,
            branch: null,
            tags: [],
            status: "open",
            created_at: "2026-04-03T12:00:00Z",
            updated_at: "2026-04-03T12:00:00Z",
            latest_message_at: "2026-04-03T12:00:00Z",
            last_message_author: "matt",
            last_message_author_handle: "matt",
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
