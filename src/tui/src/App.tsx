import { useEffect, useState } from "react";
import { Box, Text } from "ink";

import { displayNameFor, Header } from "./components/Header.js";
import { Feed } from "./components/Feed.js";
import { createRoom, type RoomDeps, type RoomState } from "./room.js";

export interface AppProps {
  deps: RoomDeps;
  you: string;
}

// Rows this App claims for itself around the feed: the Header's own
// border/roster lines, the `marginTop` gap, and a slice reserved for Task
// 10's composer and Task 13/14's prompts, none of which exist in the tree
// yet but all of which land directly below the feed. Passing
// `process.stdout.rows` straight through to Feed would let it claim the
// entire pane, which is exactly what the brief warns against -- Task 12
// also lands a thread-list overlay ON TOP of this same pane, so the feed
// was never meant to own full pane height forever.
const RESERVED_ROWS = 10;
const MIN_FEED_HEIGHT = 6;

function feedHeight(): number {
  const rows = process.stdout.rows;
  if (!rows) return 20; // not a TTY (e.g. piped output, some test harnesses) -- a reasonable fixed fallback.
  return Math.max(MIN_FEED_HEIGHT, rows - RESERVED_ROWS);
}

// Thread switching (openThread) lands in Task 12 with real keyboard
// navigation; until then nothing in this tree ever calls it, so
// `activeThreadId`/`messages` stay at their initial empty state. The open-
// threads list (ThreadRecord's topic/message_count/status, no `openThread`
// call needed) stays the orientation surface for that gap; the moment a
// thread is open, the plain list gives way to the real Feed.
export function App({ deps, you }: AppProps) {
  const [room] = useState(() => createRoom(deps));
  const [state, setState] = useState<RoomState>(() => room.getState());

  useEffect(() => {
    const unsubscribe = room.subscribe(setState);
    return () => {
      unsubscribe();
      room.close();
    };
  }, [room]);

  const resolveName = (handle: string) => displayNameFor(state, handle);

  return (
    <Box flexDirection="column">
      <Header state={state} you={you} />
      <Box flexDirection="column" marginTop={1}>
        {state.activeThreadId ? (
          <Feed messages={state.messages} height={feedHeight()} resolveName={resolveName} />
        ) : state.threads.length === 0 ? (
          <Text dimColor>No threads yet.</Text>
        ) : (
          state.threads.map((thread) => (
            <Text key={thread.id}>
              {thread.status === "resolved" ? "✔ " : "○ "}
              {thread.topic}
              <Text dimColor>
                {"  ("}
                {thread.message_count}
                {" msg"}
                {thread.message_count === 1 ? "" : "s"}
                {")"}
              </Text>
            </Text>
          ))
        )}
      </Box>
      {state.error ? <Text color="red">{state.error}</Text> : null}
    </Box>
  );
}
