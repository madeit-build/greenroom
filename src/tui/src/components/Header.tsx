import { Box, Text } from "ink";

import type { RoomState } from "../room.js";

export interface HeaderProps {
  state: RoomState;
  you: string;
}

// Exported so App.tsx can build the same handle -> display name resolution
// for Feed's `resolveName` prop -- there is exactly one convention for this
// in the TUI, not a second one invented per component.
export function displayNameFor(state: RoomState, handle: string): string {
  // Falls back to the raw handle, never to a placeholder that hides the
  // identity entirely -- an unresolved roster entry is still someone real.
  return state.identities.find((identity) => identity.handle === handle)?.display_name ?? handle;
}

// `null` means "connected, nothing to say" -- rendered below as a permanent
// green "connected" badge rather than nothing at all, so the header always
// shows a definite, at-a-glance state instead of going quiet exactly when
// there is nothing wrong to report.
function statusLabel(status: RoomState["status"]): string | null {
  if (status === "unauthorized") return "not authorized";
  if (status === "disconnected") return "disconnected";
  if (status === "connecting") return "connecting…";
  return null;
}

function statusColor(status: RoomState["status"]): "red" | "yellow" {
  return status === "unauthorized" ? "red" : "yellow";
}

// A pure function of RoomState (and the viewer's own handle) -- no fetching,
// no subscriptions. All state and side effects live in room.ts; this just
// renders whatever it is handed.
export function Header({ state, you }: HeaderProps) {
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  const label = statusLabel(state.status);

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
            return (
              <Text key={presence.agent_handle}>
                {"● "}
                {displayNameFor(state, presence.agent_handle)}
                {isYou ? " (you)" : ""}
                {"  "}
              </Text>
            );
          })
        )}
      </Box>
    </Box>
  );
}
