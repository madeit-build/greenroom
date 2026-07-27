import { MESSAGE_INTENT_FYI, MESSAGE_INTENT_VALUES } from "./constants.js";
import type { DeliveryActionPacket } from "./types.js";

// Claude Code turns each meta entry into an attribute on the <channel> tag and
// silently drops any key that is not an identifier. No error reaches the server,
// so a hyphenated key would simply cease to exist. Validated in tests.
export const META_KEY_PATTERN = /^[A-Za-z0-9_]+$/;

const KNOWN_INTENTS = new Set<string>(MESSAGE_INTENT_VALUES);

// Anything unknown becomes fyi. A sender who typos an intent gets the behaviour
// that cannot surprise them rather than an unhandled branch.
function normaliseIntent(value: unknown): string {
  return typeof value === "string" && KNOWN_INTENTS.has(value) ? value : MESSAGE_INTENT_FYI;
}

export function buildChannelPayload(
  packet: DeliveryActionPacket
): { content: string; meta: Record<string, string> } {
  const meta: Record<string, string> = {
    delivery_id: packet.delivery.id,
    intent: normaliseIntent(packet.delivery.intent)
  };

  // Absent facts are omitted rather than sent as empty strings, so an attribute
  // present in the tag always carries a real value.
  if (packet.delivery.thread_id) {
    meta.thread_id = packet.delivery.thread_id;
  }
  if (packet.delivery.message_id) {
    meta.message_id = packet.delivery.message_id;
  }
  // The sender is a display label, not a routing key. Routing stays on
  // agent_name; a later spec separates addressable from self-chosen identity
  // and should not have to unpick this format.
  if (packet.message?.author) {
    meta.sender = packet.message.author;
  }

  const lines: string[] = [];
  if (packet.message?.details) {
    lines.push(packet.message.details);
  } else {
    lines.push(packet.delivery.summary);
  }
  if (packet.delivery.action_requested) {
    lines.push(`action requested: ${packet.delivery.action_requested}`);
  }
  if (packet.delivery.thread_url) {
    lines.push(`thread: ${packet.delivery.thread_url}`);
  }

  return { content: lines.join("\n\n"), meta };
}
