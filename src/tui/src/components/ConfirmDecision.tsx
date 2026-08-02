import { Box, Text, useInput } from "ink";

import { firstLine, type MessageRecord } from "@greenroom/client";

export interface ConfirmDecisionProps {
  message: MessageRecord | null;
  authorName: string;
  busy: boolean;
  error: string | null;
  onConfirm(): void;
  onCancel(): void;
}

const NO_CONTENT_PLACEHOLDER = "(no content)";

function primaryText(message: MessageRecord): string {
  const details = (message.details ?? "").trim();
  if (details) return details;
  return (message.summary ?? "").trim() || NO_CONTENT_PLACEHOLDER;
}

export function ConfirmDecision({ message, authorName, busy, error, onConfirm, onCancel }: ConfirmDecisionProps) {
  useInput((input, key) => {
    if (busy) return;

    if (key.escape) {
      onCancel();
      return;
    }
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
