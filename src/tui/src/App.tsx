import { useEffect, useState } from "react";
import { Box, Text } from "ink";

import type { MessageIntent } from "@greenroom/client";
import { displayNameFor, Header } from "./components/Header.js";
import { Feed } from "./components/Feed.js";
import { Composer, type ComposerField } from "./components/Composer.js";
import { createRoom, type RoomDeps, type RoomState } from "./room.js";

export interface AppProps {
  deps: RoomDeps;
  you: string;
}

// Rows this App claims for itself around the feed: the Header's own
// border/roster lines, the `marginTop` gap, the Composer's own bordered box
// (now in the tree below Feed), and a little slack for Task 13/14's
// prompts. Passing `process.stdout.rows` straight through to Feed would let
// it claim the entire pane, which is exactly what the brief warns against --
// Task 12 also lands a thread-list overlay ON TOP of this same pane, so the
// feed was never meant to own full pane height forever.
const RESERVED_ROWS = 10;
const MIN_FEED_HEIGHT = 6;

// Reply is the composer instantiated with one field -- Composer.tsx (Task
// 10) is built as a stack of fields precisely so this and Task 14's
// two-field new-thread form are the same component at different arity, not
// two components. Rendered only once a thread is open -- replying to
// nothing is not a real action yet, and Task 14 gives "start a new thread"
// its own trigger when none is.
const REPLY_FIELDS: ComposerField[] = [{ key: "details", label: "reply", placeholder: "type a reply…" }];

function feedHeight(): number {
  const rows = process.stdout.rows;
  if (!rows) return 20; // not a TTY (e.g. piped output, some test harnesses) -- a reasonable fixed fallback.
  return Math.max(MIN_FEED_HEIGHT, rows - RESERVED_ROWS);
}

export interface RoomViewProps {
  state: RoomState;
  you: string;
  // Bound to room.reply -- a rejected promise means the failure already
  // landed on state.error/state.pending (room.ts's own convention: writes
  // throw after updating state), so RoomView only needs to swallow it here,
  // not re-derive a message from the error itself.
  onReply(details: string, intent: MessageIntent): Promise<void>;
}

// The composition logic itself -- which of Header/Feed/the open-threads
// fallback/Composer/the error line render for a given RoomState -- pulled
// out as its own pure function of props (no room, no subscription, no side
// effects), the same shape Header.tsx and Feed.tsx already use. This is
// what makes App.test.tsx able to exercise every branch directly against a
// RoomState fixture instead of only through a live room.
//
// That split matters concretely: thread switching (openThread) lands in
// Task 12 with real keyboard navigation, and until then nothing in the live
// `App` below ever calls it, so `activeThreadId`/`messages` stay at their
// initial empty state and a real `App` can never actually be driven into
// the branch below that renders Feed and Composer -- only RoomView, handed
// a RoomState with activeThreadId set directly, can. The open-threads list
// (ThreadRecord's topic/message_count/status, no `openThread` call needed)
// stays the orientation surface for that gap; the moment a thread is open,
// the plain list gives way to the real Feed plus a reply Composer.
export function RoomView({ state, you, onReply }: RoomViewProps) {
  const resolveName = (handle: string) => displayNameFor(state, handle);

  // Remounting <Composer key={composerGeneration} .../> is the only way to
  // clear its typed fields -- Composer.tsx (Task 10, not this task's file
  // list) owns `values` as purely-internal useState with no reset prop, and
  // stays that way. Bumped on a *successful* send only (a fresh field for
  // the next message) and on an explicit cancel (Escape, when not busy --
  // see handleCancel below); never on failure, which is exactly what keeps
  // a rejected reply's draft on screen without any special-case code path.
  const [composerGeneration, setComposerGeneration] = useState(0);

  function handleSubmit(values: Record<string, string>, intent: MessageIntent): void {
    onReply(values.details, intent)
      .then(() => setComposerGeneration((generation) => generation + 1))
      .catch(() => {
        // Already handled: room.reply() put the failure on state.error and
        // state.pending before rethrowing (see room.ts). Nothing left to do
        // here except NOT clear the composer -- the draft that triggered
        // this failure is exactly what must survive it.
      });
  }

  // The busy ruling for this task: while state.pending is true, Composer.tsx
  // (Task 10) already swallows every key including Escape -- kept as-is,
  // deliberately, rather than letting Escape dismiss a send that is still on
  // the wire. There is no cancel/abort on postMessage here, so an Escape
  // that "worked" while busy would only hide the composer while the request
  // it looked like it cancelled might still land -- an undefined "did it
  // send or not" state that is worse than a UI locked for the sub-second a
  // local round trip actually takes. Once busy is false, Escape has an
  // unambiguous, real meaning: discard the draft.
  function handleCancel(): void {
    setComposerGeneration((generation) => generation + 1);
  }

  return (
    <Box flexDirection="column">
      <Header state={state} you={you} />
      <Box flexDirection="column" marginTop={1}>
        {state.activeThreadId ? (
          <>
            <Feed messages={state.messages} height={feedHeight()} resolveName={resolveName} />
            <Composer
              key={composerGeneration}
              fields={REPLY_FIELDS}
              intent="fyi"
              busy={state.pending}
              error={state.error}
              onSubmit={handleSubmit}
              onCancel={handleCancel}
            />
          </>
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
      {/* A reply failure already renders inside the Composer above (its own
          `error` prop, right next to the draft it applies to) -- shown here
          too only when there is no Composer on screen to show it in. */}
      {!state.activeThreadId && state.error ? <Text color="red">{state.error}</Text> : null}
    </Box>
  );
}

// Owns only the Room lifecycle -- create it, subscribe, close it on unmount
// -- and hands whatever state comes out to RoomView. No rendering decisions
// live here; see RoomView above for those.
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

  return <RoomView state={state} you={you} onReply={room.reply} />;
}
