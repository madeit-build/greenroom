import { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";

import { firstLine, type MessageIntent, type MessageRecord, type ThreadRecord } from "@greenroom/client";
import { displayNameFor, Header } from "./components/Header.js";
import { Feed } from "./components/Feed.js";
import { Composer, type ComposerField } from "./components/Composer.js";
import { ThreadOverlay } from "./components/ThreadOverlay.js";
import { ConfirmDecision } from "./components/ConfirmDecision.js";
import { createRoom, type RoomDeps, type RoomState } from "./room.js";

export interface AppProps {
  deps: RoomDeps;
  you: string;
}

// Rows this App claims for itself around the feed: the Header's own
// border/roster lines, the `marginTop` gap, the Composer's own bordered box
// (now in the tree below Feed), and a little slack for Task 14's own prompt.
// Passing `process.stdout.rows` straight through to Feed would let it claim
// the entire pane, which is exactly what the brief warns against -- Task 12
// renders ThreadOverlay (and now ConfirmDecision) in this exact same pane
// (replacing Feed+Composer while open, not stacking on top of them -- Ink
// has no z-index), so the feed was never meant to own full pane height
// forever.
const RESERVED_ROWS = 10;
const MIN_FEED_HEIGHT = 6;

// Reply is the composer instantiated with one field -- Composer.tsx (Task
// 10) is built as a stack of fields precisely so this and Task 14's
// two-field new-thread form are the same component at different arity, not
// two components. Rendered only once a thread is open and not yet decided --
// see `isDecided` below for why a decided thread swaps this for a banner
// instead.
const REPLY_FIELDS: ComposerField[] = [{ key: "details", label: "reply", placeholder: "type a reply…" }];

// The two-field instantiation Task 10's bet was actually about: same
// component, same file, nothing here special-cases the arity. Field keys
// match room.startThread's own parameter names (`topic`, `details`) so
// handleStartThreadSubmit below can pass `values` straight through without a
// translation layer.
// `topic`'s maxLength is ThreadCreateRequest.topic's own server-side cap
// (`Field(min_length=1, max_length=200)`, agent_collab/models.py) -- typing
// past it is now impossible rather than merely rejected on submit, so the
// 422 that cap used to be able to produce is unreachable through this form.
// `details` gets no cap here: MessageCreateRequest.details has none either,
// and the summary derived from it (room.startThread's own `firstLine(details)`)
// tops out at firstLine's own 120-character truncation -- comfortably under
// ThreadCreateRequest.summary's separate 500-character cap, so that path
// never needed a guard of its own.
const NEW_THREAD_FIELDS: ComposerField[] = [
  { key: "topic", label: "topic", placeholder: "what's this about…", maxLength: 200 },
  { key: "details", label: "message", placeholder: "type the first message…" },
];

function feedHeight(): number {
  const rows = process.stdout.rows;
  if (!rows) return 20; // not a TTY (e.g. piped output, some test harnesses) -- a reasonable fixed fallback.
  return Math.max(MIN_FEED_HEIGHT, rows - RESERVED_ROWS);
}

const NO_CONTENT_PLACEHOLDER = "(no content)";

// Same details-over-summary precedence as ConfirmDecision.tsx's own
// `primaryText` and Feed.tsx's `bodyFor` -- kept as a third private copy
// rather than exported from either, matching how neither of those exports
// theirs. What must not be reinvented is the truncation: `firstLine` (from
// @greenroom/client) does that, same as everywhere else in this app that
// quotes a message.
function quotedFirstLine(message: MessageRecord): string {
  const details = (message.details ?? "").trim();
  const text = details || (message.summary ?? "").trim() || NO_CONTENT_PLACEHOLDER;
  return firstLine(text);
}

// What renders in place of the Composer once a thread is decided
// (`thread.decision_message_id` set). The decision message is, by
// construction, always the LAST message the thread will ever have -- once
// decided, add_message returns 409 for anything more (main.py:716-723) --
// and MAX_FEED_MESSAGES windowing only ever drops from the front, so it is
// always the tail of `state.messages` for any thread this client has
// actually opened. `messages.find` (not `.at(-1)`) is used anyway, defensive
// against the one case where that isn't true: a thread decided by someone
// else, observed only via the thread.changed refetch, whose messages this
// client has not fetched at all -- state.messages would then belong to
// whichever OTHER thread was last opened, not this one, and searching it
// for a ThreadRecord.decision_message_id that identifies a message from a
// different thread entirely must not falsely match.
function decidedBannerText(thread: ThreadRecord, messages: MessageRecord[]): string {
  const decidedBy = thread.decided_by ?? "someone";
  const decisionMessage = messages.find((message) => message.id === thread.decision_message_id);
  if (!decisionMessage) return `decided by ${decidedBy}`;
  return `decided by ${decidedBy}: "${quotedFirstLine(decisionMessage)}"`;
}

export interface RoomViewProps {
  state: RoomState;
  you: string;
  // Bound to room.reply -- a rejected promise means the failure already
  // landed on state.error/state.pending (room.ts's own convention: writes
  // throw after updating state), so RoomView only needs to swallow it here,
  // not re-derive a message from the error itself.
  onReply(details: string, intent: MessageIntent): Promise<void>;
  // Bound to room.openThread/openOverlay/openConfirmDecision/closeModal --
  // narrow callbacks, not the whole Room object, matching onReply above:
  // RoomView stays a pure function of props (no store reference of its
  // own), the same discipline Header.tsx and Feed.tsx already hold to.
  onPickThread(threadId: string): void;
  onOpenOverlay(): void;
  onOpenConfirmDecision(): void;
  // Bound to room.openNewThread -- same narrow-callback shape as the two
  // above, matching room.startThread's own generalization of RoomModal (see
  // room.ts's own comment on why this earned a fourth union member, not a
  // fourth boolean).
  onOpenNewThread(): void;
  // Bound to room.startThread. Same rejected-promise contract as onReply
  // above: a failure already landed on state.error/state.pending (and, per
  // startThread's own comment, may ALSO have already opened the thread it
  // failed to post into) before rethrowing, so RoomView only needs to
  // swallow it here.
  onStartThread(topic: string, details: string, intent: MessageIntent): Promise<void>;
  // Generalizes Task 12's onDismissOverlay -- ThreadOverlay's onDismiss AND
  // ConfirmDecision's onCancel both wire to this same callback now, matching
  // room.closeModal()'s own generalization (see room.ts's RoomModal
  // comment).
  onDismissModal(): void;
  // Same shape as onReply above: a rejected promise means room.ts already
  // put the failure on state.error (and left state.modal alone -- see
  // decideWithLatest's own comment for why) before rethrowing.
  onDecideWithLatest(): Promise<void>;
}

// The composition logic itself -- which of Header/the overlay/the confirm
// prompt/Feed/the decided banner/the open-threads fallback/Composer/the
// error line render for a given RoomState -- pulled out as its own pure
// function of props (no room, no subscription, no side effects), the same
// shape Header.tsx and Feed.tsx already use. This is what makes
// App.test.tsx able to exercise every branch directly against a RoomState
// fixture instead of only through a live room, even though a live `App` can
// reach every branch too -- Ctrl-K/Ctrl-R -> a modal -> Enter/y/n is real
// keyboard navigation, not just a RoomState fixture's doing.
export function RoomView({
  state, you, onReply, onPickThread, onOpenOverlay, onOpenConfirmDecision, onOpenNewThread, onDismissModal,
  onDecideWithLatest, onStartThread,
}: RoomViewProps) {
  const resolveName = (handle: string) => displayNameFor(state, handle);
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  const isDecided = Boolean(activeThread?.decision_message_id);
  // Read fresh on every render, not snapshotted into `state.modal` when the
  // confirm prompt opens -- a message.created broadcast for this same
  // thread (someone else posting while the prompt is up, before this
  // client's own confirm/cancel lands) must change what "the newest
  // message" means for a still-open confirmation exactly the way it would
  // for the feed itself. See decideWithLatest's own comment in room.ts for
  // the one case this is NOT honest to claim (a >200-message thread's
  // initial fetch).
  const latestMessage = state.messages.at(-1) ?? null;

  // The brief's own spec for Task 12 said "Tab opens [the overlay]," but Tab
  // is already Composer's field-cycle key, and Composer is mounted for
  // exactly as long as a thread is open. Ctrl-K/Ctrl-R are the substitutes:
  // both confirmed distinct from Tab and from each other against Ink's own
  // parser (node_modules/ink/build/parse-keypress.js) -- neither 0x0b nor
  // 0x12 is one of the bytes special-cased before the generic ctrl+letter
  // branch (unlike 0x09 Tab/Ctrl-I, 0x0d Return/Ctrl-M, 0x0a Enter/Ctrl-J,
  // 0x1b Escape/Ctrl-[), so both fall through to `{ name, ctrl: true }`, the
  // same mechanism Composer's own Ctrl-T/Ctrl-S already rely on. Neither
  // collides with anything Composer.tsx binds either, at any field count:
  // an unrecognized ctrl chord falls into Composer's own catch-all
  // (`if (key.return || key.ctrl || key.meta) return;`) and is silently
  // dropped there -- this handler and Composer's each see the same
  // keystroke independently (Ink's useInput has no single-listener
  // exclusivity; see node_modules/ink/build/hooks/use-input.js).
  //
  // Both are guarded on `state.modal === "none"` -- the general "is
  // anything already open" check RoomModal replaced Task 12's
  // `!state.overlayOpen` with (see room.ts's own comment): this is exactly
  // the carry-in fix, Ctrl-K can no longer reopen the picker underneath
  // ConfirmDecision, or vice versa for Ctrl-R against the picker. Ctrl-R
  // additionally requires an active, not-yet-decided thread -- opening a
  // confirmation for a thread with nothing left to decide (or no thread
  // open at all) would have nowhere useful to go. Both also require
  // `!state.pending`, the same "busy locks everything" rule Composer's own
  // useInput already applies to itself, now covering a decide in flight too
  // (state.pending is shared -- see room.ts's own comment on the field).
  useInput((input, key) => {
    if (key.ctrl && input === "k" && state.modal === "none" && !state.pending) {
      onOpenOverlay();
      return;
    }
    if (key.ctrl && input === "r" && state.modal === "none" && !state.pending && state.activeThreadId && !isDecided) {
      onOpenConfirmDecision();
      return;
    }
    // Ctrl-N, Task 14's own binding: confirmed distinct from every chord
    // already claimed here the same way Ctrl-K/Ctrl-R were (room.ts's own
    // module comment on RoomModal) -- 0x0e falls into parseKeypress's generic
    // `s.length === 1 && s <= '\x1a'` ctrl+letter branch
    // (node_modules/ink/build/parse-keypress.js), producing `{ name: 'n',
    // ctrl: true }`, the same mechanism Ctrl-K/Ctrl-R/Composer's own
    // Ctrl-T/Ctrl-S already rely on. No active-thread requirement, unlike
    // Ctrl-R: starting a fresh conversation is exactly what a human with zero
    // threads open needs, so the guard is the same bare "nothing already
    // open, nothing already in flight" check Ctrl-K uses.
    if (key.ctrl && input === "n" && state.modal === "none" && !state.pending) {
      onOpenNewThread();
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

  // ConfirmDecision's own module comment explains why 'y' can never fire
  // this when `latestMessage` is null -- nothing extra to guard here.
  // Mirrors handleSubmit's own catch: room.decideWithLatest() already put
  // the failure on state.error (and left state.modal alone, so
  // ConfirmDecision stays mounted showing it) before rethrowing.
  function handleConfirmDecision(): void {
    onDecideWithLatest().catch(() => {});
  }

  // Deliberately no composerGeneration-style remount here, on success OR
  // failure -- unlike handleSubmit above. On success, `state.modal` itself
  // flips away from "newThread" (room.startThread's own doing), which
  // unmounts this Composer by taking the whole branch below out of the tree;
  // there is no "next new thread" to clear a draft for from the same mount.
  // On failure, the whole point is that this exact instance stays put with
  // its typed topic/body untouched -- see room.startThread's own comment for
  // why a postMessage failure does not remount it either, even though the
  // thread it's now attached to has already changed under it.
  function handleStartThread(values: Record<string, string>, intent: MessageIntent): void {
    onStartThread(values.topic, values.details, intent).catch(() => {
      // Already handled: room.startThread() put the failure on state.error
      // (and, for a postMessage failure specifically, already opened the
      // thread it couldn't post into) before rethrowing. Nothing left to do.
    });
  }

  return (
    <Box flexDirection="column">
      <Header state={state} you={you} />
      <Box flexDirection="column" marginTop={1}>
        {state.modal === "threadPicker" ? (
          // Ink has no z-index and no way to paint one tree on top of
          // another -- "renders over the feed, not beside it" (the design
          // spec's own words) is achieved here by rendering the overlay
          // INSTEAD of Feed+Composer while it is open, not literally on top
          // of them. A second pane is unusable at the plan's 60-column
          // floor, which is why beside was never on the table either. When
          // this branch is active neither Feed nor Composer is mounted at
          // all, which is also what keeps the Ctrl-K fix real: there is no
          // Composer around to contend with Tab/arrows/Enter while the
          // picker itself is up.
          <ThreadOverlay
            threads={state.threads}
            activeThreadId={state.activeThreadId}
            readCounts={state.readCounts}
            onPick={onPickThread}
            onDismiss={onDismissModal}
          />
        ) : state.modal === "confirmDecision" ? (
          // Same "replaces, does not stack" reasoning as ThreadOverlay
          // above -- the whole point of proposing the most recent message
          // instead of a selection cursor (the brief's own central
          // constraint) is that this prompt never has to share the screen
          // with a Composer a human could otherwise still be typing into.
          <ConfirmDecision
            message={latestMessage}
            authorName={latestMessage ? resolveName(latestMessage.author) : ""}
            busy={state.pending}
            error={state.error}
            onConfirm={handleConfirmDecision}
            onCancel={onDismissModal}
          />
        ) : state.modal === "newThread" ? (
          // Same "replaces, does not stack" reasoning as ThreadOverlay/
          // ConfirmDecision above -- and the reason room.startThread keeps
          // this branch on screen through a postMessage failure rather than
          // flipping activeThreadId's own branch below out from under it: no
          // second Composer instance ever exists for this call, so there is
          // nothing to thread a preserved draft into.
          <Composer
            fields={NEW_THREAD_FIELDS}
            intent="fyi"
            busy={state.pending}
            error={state.error}
            onSubmit={handleStartThread}
            onCancel={onDismissModal}
          />
        ) : state.activeThreadId ? (
          <>
            <Feed messages={state.messages} height={feedHeight()} resolveName={resolveName} />
            {isDecided && activeThread ? (
              // A decided thread rejects new messages with 409
              // (main.py:716-723) -- Composer is unmounted rather than left
              // up to fail on submit, so nothing invites typing into a
              // thread the human (or someone else) just closed. This banner
              // is the one place decision_message_id/decided_by actually
              // render; the feed above still shows the decision message
              // itself in place, just like every other message in it.
              <Box borderStyle="round" paddingX={1}>
                <Text color="green">{"✔ "}{decidedBannerText(activeThread, state.messages)}</Text>
              </Box>
            ) : (
              <Composer
                key={composerGeneration}
                fields={REPLY_FIELDS}
                intent="fyi"
                busy={state.pending}
                error={state.error}
                onSubmit={handleSubmit}
                onCancel={handleCancel}
              />
            )}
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
      {/* A reply/decide failure already renders inside the Composer/
          ConfirmDecision above (its own `error` prop, right next to the
          draft or prompt it applies to) -- shown here too only when neither
          is on screen to show it in. */}
      {!state.activeThreadId && state.modal === "none" && state.error ? (
        <Text color="red">{state.error}</Text>
      ) : null}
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
      onOpenConfirmDecision={room.openConfirmDecision}
      onOpenNewThread={room.openNewThread}
      onDismissModal={room.closeModal}
      onDecideWithLatest={room.decideWithLatest}
      onStartThread={room.startThread}
    />
  );
}
