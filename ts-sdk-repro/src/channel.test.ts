import { describe, expect, it } from "vitest";
import { buildChannelPayload, META_KEY_PATTERN } from "./channel.js";
import type { DeliveryActionPacket } from "./types.js";

function packet(overrides: Record<string, unknown> = {}): DeliveryActionPacket {
  // delivery is built once and re-applied after `...overrides` below, because
  // spreading overrides last would let an overrides.delivery replace the whole
  // delivery object instead of merging into it.
  const delivery = {
    id: "d_44",
    agent_name: "wren",
    host_id: "host-1",
    host_type: "claude-code",
    reason: "targeted_mention",
    summary: "is the restore drill on the calendar?",
    details: null,
    action_requested: null,
    thread_id: "t_19f",
    message_id: "m_882",
    thread_url: "http://127.0.0.1:8060/threads/t_19f",
    required_capabilities: [],
    status: "claimed",
    created_at: "2026-07-26T00:00:00Z",
    claimed_at: null,
    acknowledged_at: null,
    intent: "question",
    ...(overrides.delivery as object ?? {})
  };

  const withoutDelivery = {
    agentName: "wren",
    hostId: "host-1",
    thread: null,
    message: {
      id: "m_882",
      thread_id: "t_19f",
      author: "dex",
      author_avatar: null,
      summary: "restore drill",
      details: "Wren, is the vault restore drill on the calendar?",
      action_requested: null,
      artifacts: [],
      created_at: "2026-07-26T00:00:00Z"
    },
    ...overrides
  };

  return { ...withoutDelivery, delivery } as DeliveryActionPacket;
}

describe("buildChannelPayload", () => {
  it("carries the routing facts as meta", () => {
    const { meta } = buildChannelPayload(packet());
    expect(meta.thread_id).toBe("t_19f");
    expect(meta.message_id).toBe("m_882");
    expect(meta.delivery_id).toBe("d_44");
    expect(meta.intent).toBe("question");
  });

  it("uses the message author as the sender label", () => {
    const { meta } = buildChannelPayload(packet());
    expect(meta.sender).toBe("dex");
  });

  // Every key becomes a <channel> tag attribute, and Claude Code SILENTLY DROPS
  // keys that are not identifiers. A hyphen would make the key vanish with no
  // error anywhere, so this test is the only thing standing between a typo and
  // a routing fact disappearing in production.
  it("emits only identifier-safe meta keys", () => {
    const { meta } = buildChannelPayload(packet());
    for (const key of Object.keys(meta)) {
      expect(key, `meta key ${key} would be silently dropped`).toMatch(META_KEY_PATTERN);
    }
  });

  it("omits meta entries that have no value rather than sending empty strings", () => {
    const { meta } = buildChannelPayload(
      packet({ delivery: { thread_id: null, message_id: null }, message: null })
    );
    expect(meta).not.toHaveProperty("thread_id");
    expect(meta).not.toHaveProperty("message_id");
    expect(meta).not.toHaveProperty("sender");
  });

  it("defaults a missing intent to fyi", () => {
    const p = packet();
    delete (p.delivery as Record<string, unknown>).intent;
    expect(buildChannelPayload(p).meta.intent).toBe("fyi");
  });

  it("defaults an unrecognised intent to fyi rather than passing it through", () => {
    const p = packet();
    (p.delivery as Record<string, unknown>).intent = "explode";
    expect(buildChannelPayload(p).meta.intent).toBe("fyi");
  });

  it("puts the message body in the content", () => {
    const { content } = buildChannelPayload(packet());
    expect(content).toContain("is the vault restore drill on the calendar?");
  });
});
