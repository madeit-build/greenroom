import { useEffect, useState } from "react";
import { Box, Text } from "ink";

import { Header } from "./components/Header.js";
import { createRoom, type RoomDeps, type RoomState } from "./room.js";

export interface AppProps {
  deps: RoomDeps;
  you: string;
}

// Thread switching (openThread) lands in Task 12 with real keyboard
// navigation; for now this renders the open-threads list itself, which
// ThreadRecord already carries enough of (topic, message_count,
// last_message_author) to show without ever calling openThread. The
// message feed for a specific thread is Task 9.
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

  return (
    <Box flexDirection="column">
      <Header state={state} you={you} />
      <Box flexDirection="column" marginTop={1}>
        {state.threads.length === 0 ? (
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
