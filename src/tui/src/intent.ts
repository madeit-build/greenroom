import type { MessageIntent } from "@greenroom/client";

// Markers live here rather than in @greenroom/client because they are
// presentation, not protocol; the browser renders the same intents its own
// way. They live in one file rather than two because Record<MessageIntent, T>
// only forces both copies to cover every intent, not to agree on the glyph.
const MARKERS: Record<MessageIntent, string> = {
  fyi: "·",
  question: "?",
  answer: "=",
  handoff: "→",
};

export const INTENT_ORDER: MessageIntent[] = ["fyi", "question", "answer", "handoff"];

// An intent the server added but this build does not know renders as fyi
// rather than as a blank column.
export function intentMarker(intent: string): string {
  return MARKERS[intent as MessageIntent] ?? MARKERS.fyi;
}

export function nextIntent(intent: MessageIntent): MessageIntent {
  const index = INTENT_ORDER.indexOf(intent);
  return INTENT_ORDER[(index + 1) % INTENT_ORDER.length];
}
