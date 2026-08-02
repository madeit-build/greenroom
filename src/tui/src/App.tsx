import { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";

import type { MessageIntent } from "@greenroom/client";
import { displayNameFor, Header } from "./components/Header.js";
import { Feed } from "./components/Feed.js";
import { Composer, type ComposerField } from "./components/Composer.js";
import { ThreadOverlay } from "./components/ThreadOverlay.js";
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
// Task 12 renders ThreadOverlay in this exact same pane (replacing
// Feed+Composer while open, not stacking on top of them -- Ink has no
// z-index), so the feed was never meant to own full pane height forever.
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
  // Bound to room.openThread/openOverlay/closeOverlay -- narrow callbacks,
  // not the whole Room object, matching onReply above: RoomView stays a
  // pure function of props (no store reference of its own), the same
  // discipline Header.tsx and Feed.tsx already hold to.
  onPickThread(threadId: string): void;
  onOpenOverlay(): void;
  onDismissOverlay(): void;
}

// The composition logic itself -- which of Header/the overlay/Feed/the
// open-threads fallback/Composer/the error line render for a given
// RoomState -- pulled out as its own pure function of props (no room, no
// subscription, no side effects), the same shape Header.tsx and Feed.tsx
// already use. This is what makes App.test.tsx able to exercise every
// branch directly against a RoomState fixture instead of only through a
// live room, even though as of this task (Task 12) a live `App` really can
// reach every branch -- Ctrl-K -> ThreadOverlay -> Enter is real keyboard
// navigation now, not just a RoomState fixture's doing. The open-threads
// list (ThreadRecord's topic/message_count/status, no interaction of its
// own) stays the orientation surface for "you have threads, Ctrl-K to open
// one"; the moment a thread is open, it gives way to the real Feed plus a
// reply Composer.
export function RoomView({ state, you, onReply, onPickThread, onOpenOverlay, onDismissOverlay }: RoomViewProps) {
  const resolveName = (handle: string) => displayNameFor(state, handle);

  // The brief's own spec for this task says "Tab opens it," but Tab is
  // already Composer's field-cycle key (Task 10), and Composer is mounted
  // for exactly as long as a thread is open -- the one case where thread
  // switching actually matters. With one field that collision is invisible
  // (cycling a single field back to itself looks like a no-op); Task 14
  // gives the new-thread composer two fields, where it would stop being
  // invisible and start eating a real keystroke. Ctrl-K is the substitute:
  // confirmed distinct from Tab against Ink's own parser
  // (node_modules/ink/build/parse-keypress.js) -- 0x0b is not one of the
  // bytes special-cased before the generic ctrl+letter branch (unlike 0x09
  // Tab/Ctrl-I, 0x0d Return/Ctrl-M, 0x0a Enter/Ctrl-J, 0x1b Escape/Ctrl-[),
  // so it falls through to `{ name: 'k', ctrl: true }`, the same mechanism
  // Composer's own Ctrl-T/Ctrl-S already rely on. It also does not collide
  // with anything Composer.tsx currently binds, at any field count: an
  // unrecognized ctrl chord falls into Composer's own catch-all
  // (`if (key.return || key.ctrl || key.meta) return;`) and is silently
  // dropped there, so Task 14's two-field composer needs no change at all --
  // this handler and Composer's each see the same keystroke independently
  // (Ink's useInput has no single-listener exclusivity; see
  // node_modules/ink/build/hooks/use-input.js) and neither interferes with
  // the other. Guarded against reopening (state.overlayOpen) and against a
  // reply mid-flight (state.pending) -- the same "busy locks everything"
  // rule Composer's own useInput already applies to itself.
  useInput((input, key) => {
    if (key.ctrl && input === "k" && !state.overlayOpen && !state.pending) {
      onOpenOverlay();
    }
  });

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
        {state.overlayOpen ? (
          // Ink has no z-index and no way to paint one tree on top of
          // another -- "renders over the feed, not beside it" (the design
          // spec's own words) is achieved here by rendering the overlay
          // INSTEAD of Feed+Composer while it is open, not literally on top
          // of them. A second pane is unusable at the plan's 60-column
          // floor, which is why beside was never on the table either. When
          // this branch is active neither Feed nor Composer is mounted at
          // all, which is also what keeps this task's Ctrl-K fix real:
          // there is no Composer around to contend with Tab/arrows/Enter
          // while the picker itself is up.
          <ThreadOverlay
            threads={state.threads}
            activeThreadId={state.activeThreadId}
            readCounts={state.readCounts}
            onPick={onPickThread}
            onDismiss={onDismissOverlay}
          />
        ) : state.activeThreadId ? (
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
      {!state.activeThreadId && !state.overlayOpen && state.error ? <Text color="red">{state.error}</Text> : null}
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

  return (
    <RoomView
      state={state}
      you={you}
      onReply={room.reply}
      onPickThread={room.openThread}
      onOpenOverlay={room.openOverlay}
      onDismissOverlay={room.closeOverlay}
    />
  );
}
