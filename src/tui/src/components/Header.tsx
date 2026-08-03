import { Box, Text } from "ink";

import type { RoomState } from "../room.js";
import { availableChords } from "../keymap.js";

export interface HeaderProps {
  state: RoomState;
  you: string;
}

export function displayNameFor(state: RoomState, handle: string): string {
  return state.identities.find((identity) => identity.handle === handle)?.display_name ?? handle;
}

// Null renders as a permanent green "connected" badge, not nothing, so the
// header always shows a definite state instead of going quiet when nothing
// is wrong.
function statusLabel(status: RoomState["status"]): string | null {
  if (status === "unauthorized") return "not authorized";
  if (status === "disconnected") return "disconnected";
  if (status === "connecting") return "connecting…";
  return null;
}

function statusColor(status: RoomState["status"]): "red" | "yellow" {
  return status === "unauthorized" ? "red" : "yellow";
}

// The API derives this from the presence TTL, so anything that is not
// explicitly offline is treated as here - an unrecognised status should read as
// present rather than silently hiding an agent who is working.
const PRESENCE_STATUS_OFFLINE = "offline";

export function Header({ state, you }: HeaderProps) {
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  const label = statusLabel(state.status);
  const chords = availableChords(state);

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Box justifyContent="space-between">
        <Text bold>Greenroom</Text>
        {label ? <Text color={statusColor(state.status)}>{label}</Text> : <Text color="green">connected</Text>}
      </Box>
      <Text dimColor>{activeThread ? activeThread.topic : "no thread open"}</Text>
      <Box flexWrap="wrap">
        {state.presence.length === 0 ? (
          <Text dimColor>nobody else here yet</Text>
        ) : (
          state.presence.map((presence) => {
            const isYou = presence.agent_handle === you;
            const isOffline = presence.status === PRESENCE_STATUS_OFFLINE;
            return (
              <Text key={presence.agent_handle} dimColor={isOffline}>
                {isOffline ? "○ " : "● "}
                {displayNameFor(state, presence.agent_handle)}
                {isYou ? " (you)" : ""}
                {"  "}
              </Text>
            );
          })
        )}
      </Box>
      {/* flexWrap keeps the trailing separator between chords. Without it Ink
          still wraps and still keeps each label intact, but the gaps collapse and
          the row renders as "^K threads^N new^U unread". Not a width guard: Ink
          holds the pane to its columns either way. */}
      {chords.length > 0 ? (
        <Box flexWrap="wrap">
          {chords.map((chord) => (
            <Text key={chord.key} dimColor>
              {chord.key}
              {" "}
              {chord.label}
              {"  "}
            </Text>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}
