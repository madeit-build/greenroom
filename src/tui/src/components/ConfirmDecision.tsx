import { Box, Text, useInput } from "ink";

import { firstLine, type MessageRecord } from "@greenroom/client";

export interface ConfirmDecisionProps {
  // Null means the active thread has no messages yet -- there is nothing a
  // decision could name (POST /threads/{id}/decision requires message_id,
  // DecideThreadRequest, agent_collab/models.py:119-120). This component is
  // the one place that renders BOTH that case and the real confirmation, so
  // there is a single surface for "^r" to render into rather than RoomView
  // branching on emptiness itself before it ever mounts this component.
  message: MessageRecord | null;
  // Resolved once by the caller (RoomView, via the same displayNameFor
  // Header/Feed already use), not looked up here -- this component takes no
  // RoomState reference, matching Feed's `resolveName` and Composer's
  // prop-only discipline, so it can be rendered and tested with a plain
  // string instead of a full roster fixture.
  authorName: string;
  busy: boolean;
  error: string | null;
  onConfirm(): void;
  onCancel(): void;
}

const NO_CONTENT_PLACEHOLDER = "(no content)";

// Mirrors Feed.tsx's own `bodyFor` precedence (details, the actual message
// body, over summary, an authored caption) without importing it -- Feed.tsx
// keeps that helper private the same way this one stays private to this
// file. What must NOT be reinvented here is the truncation itself: `text`
// is handed to the shared `firstLine` (from @greenroom/client, mirroring
// first_line() in agent_collab/summaries.py) rather than a second
// line-and-length rule living in this component.
function primaryText(message: MessageRecord): string {
  const details = (message.details ?? "").trim();
  if (details) return details;
  return (message.summary ?? "").trim() || NO_CONTENT_PLACEHOLDER;
}

// A pure function of props -- no fetches, no store access. RoomView owns
// deciding WHEN this renders (state.modal === "confirmDecision") and WHICH
// message to quote (state.messages.at(-1), read fresh on every render); this
// component only renders whatever it is handed and reports two outcomes:
// confirmed or cancelled.
export function ConfirmDecision({ message, authorName, busy, error, onConfirm, onCancel }: ConfirmDecisionProps) {
  useInput((input, key) => {
    // Same "busy locks everything" rule Composer.tsx and ThreadOverlay.tsx
    // apply to their own in-flight/navigation actions: there is no
    // abort on the decide POST, so a Escape or 'n' that appeared to work
    // while the request is still on the wire would leave an undefined
    // "did it decide or not" state.
    if (busy) return;

    if (key.escape) {
      onCancel();
      return;
    }
    // Nothing to confirm -- only Escape (above) does anything. 'y' is
    // deliberately not wired to onConfirm here, which is what keeps Ctrl-R
    // on an empty thread from ever reaching room.decideWithLatest(): this
    // is the one path that would call it, and it never does when `message`
    // is null.
    if (!message) return;

    if (input === "y") {
      onConfirm();
      return;
    }
    if (input === "n") {
      onCancel();
      return;
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      {message ? (
        <>
          <Text>
            {"decide with "}
            <Text bold>{authorName}</Text>
            {": \""}
            {firstLine(primaryText(message))}
            {"\"? y/n"}
          </Text>
          <Text dimColor>{busy ? "deciding…" : "y confirm · n cancel · Esc cancel"}</Text>
        </>
      ) : (
        <>
          <Text dimColor>nothing to decide with</Text>
          <Text dimColor>Esc close</Text>
        </>
      )}
      {error ? <Text color="red">{error}</Text> : null}
    </Box>
  );
}
