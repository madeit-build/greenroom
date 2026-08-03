import { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";

import { firstLine, type MessageIntent, type MessageRecord, type ThreadRecord } from "@greenroom/client";
import { displayNameFor, Header } from "./components/Header.js";
import { Feed, windowToHeight } from "./components/Feed.js";
import { Composer, type ComposerField } from "./components/Composer.js";
import { ThreadOverlay } from "./components/ThreadOverlay.js";
import { ConfirmDecision } from "./components/ConfirmDecision.js";
import { createRoom, type RoomDeps, type RoomState } from "./room.js";
import { nextUnreadThreadId } from "./unread.js";

export interface AppProps {
  deps: RoomDeps;
  you: string;
}

// Rows reserved for Header, the marginTop gap, and Composer's own border, so Feed
// doesn't claim the full pane height for itself.
const RESERVED_ROWS = 10;
const MIN_FEED_HEIGHT = 6;

// Same Composer component as NEW_THREAD_FIELDS below, just instantiated with one field.
const REPLY_FIELDS: ComposerField[] = [{ key: "details", label: "reply", placeholder: "type a reply…" }];

// `topic`'s maxLength mirrors the server's own cap on ThreadCreateRequest.topic, so a
// too-long topic can't be typed rather than merely rejected on submit. `details` is left
// uncapped since its derived summary truncates well under the server's own separate cap.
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

function quotedFirstLine(message: MessageRecord): string {
  const details = (message.details ?? "").trim();
  const text = details || (message.summary ?? "").trim() || NO_CONTENT_PLACEHOLDER;
  return firstLine(text);
}

// Uses `messages.find`, not `.at(-1)`: for a thread decided by someone else and only seen via
// a refetch, `state.messages` may still belong to a different thread entirely, and matching
// against `decision_message_id` must not false-positive on it.
function decidedBannerText(thread: ThreadRecord, messages: MessageRecord[]): string {
  const decidedBy = thread.decided_by ?? "someone";
  const decisionMessage = messages.find((message) => message.id === thread.decision_message_id);
  if (!decisionMessage) return `decided by ${decidedBy}`;
  return `decided by ${decidedBy}: "${quotedFirstLine(decisionMessage)}"`;
}

export interface RoomViewProps {
  state: RoomState;
  you: string;
  // A rejected promise means the failure already landed on state.error; RoomView only needs
  // to swallow it here, not re-derive a message from it.
  onReply(details: string, intent: MessageIntent): Promise<void>;
  onPickThread(threadId: string): void;
  onOpenOverlay(): void;
  onOpenConfirmDecision(): void;
  onOpenNewThread(): void;
  // Same rejected-promise contract as onReply above; a postMessage failure here may also have
  // already opened the thread it couldn't post into.
  onStartThread(topic: string, details: string, intent: MessageIntent): Promise<void>;
  onDismissModal(): void;
  onDecideWithLatest(): Promise<void>;
  // Page sizes are computed here rather than in the store, which has no idea
  // how tall the terminal is or how many messages currently fit in it.
  onScrollUp(count: number): void;
  onScrollDown(count: number): void;
  onScrollToBottom(): void;
}

// One message of overlap between pages, so the message you were reading at the
// edge is still on screen after the jump rather than skipped past.
function pageSize(state: RoomState): number {
  const visible = windowToHeight(state.messages, feedHeight(), state.scrollOffset).length;
  return Math.max(1, visible - 1);
}

// Pure function of props, with no room subscription of its own, so App.test.tsx can exercise
// every branch directly against a RoomState fixture.
export function RoomView({
  state, you, onReply, onPickThread, onOpenOverlay, onOpenConfirmDecision, onOpenNewThread, onDismissModal,
  onDecideWithLatest, onStartThread, onScrollUp, onScrollDown, onScrollToBottom,
}: RoomViewProps) {
  const resolveName = (handle: string) => displayNameFor(state, handle);
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  const isDecided = Boolean(activeThread?.decision_message_id);
  // Read fresh on every render, not snapshotted: a message.created broadcast while the confirm
  // prompt is open should update what counts as "the newest message" the same way it would for
  // the feed itself.
  const latestMessage = state.messages.at(-1) ?? null;

  // Ctrl-K/Ctrl-R/Ctrl-N fall through Ink's keypress parser to a plain ctrl+letter chord,
  // distinct from Tab (Ctrl-I, Composer's own field-cycle key) and from Composer's Ctrl-T/Ctrl-S.
  // Ink's useInput has no listener exclusivity, so every handler sees every keystroke, which is
  // why each guard below checks state.modal/state.pending itself instead of assuming focus.
  useInput((input, key) => {
    if (key.ctrl && input === "k" && state.modal === "none" && !state.pending) {
      onOpenOverlay();
      return;
    }
    if (key.ctrl && input === "r" && state.modal === "none" && !state.pending && state.activeThreadId && !isDecided) {
      onOpenConfirmDecision();
      return;
    }
    if (key.ctrl && input === "n" && state.modal === "none" && !state.pending) {
      onOpenNewThread();
      return;
    }

    // Deliberately not gated on state.activeThreadId, unlike the scroll keys
    // below: with nothing open this is the fastest path into whatever is
    // waiting, which is exactly when you most want it.
    if (key.ctrl && input === "u" && state.modal === "none") {
      const target = nextUnreadThreadId(state.threads, state.activeThreadId, state.readCounts);
      if (target) onPickThread(target);
      return;
    }

    // Scrolling is deliberately not gated on state.pending, unlike the keys
    // above: reading back through history while a reply is on the wire is
    // both harmless and exactly when you want to check what you replied to.
    // PageUp/PageDown reach here untouched because Composer ignores keys that
    // carry no printable input, and Ctrl-B because it ignores every ctrl chord
    // that isn't its own Ctrl-T/Ctrl-S.
    if (state.modal !== "none" || !state.activeThreadId) return;
    if (key.pageUp) {
      onScrollUp(pageSize(state));
      return;
    }
    if (key.pageDown) {
      onScrollDown(pageSize(state));
      return;
    }
    if (key.ctrl && input === "b") {
      onScrollToBottom();
    }
  });

  // Remounting Composer via a bumped key is the only way to clear its internally-owned field
  // state. Bumped on a successful send or an explicit cancel, never on failure, so a rejected
  // reply's draft stays on screen without any special-case code path.
  const [composerGeneration, setComposerGeneration] = useState(0);

  function handleSubmit(values: Record<string, string>, intent: MessageIntent): void {
    onReply(values.details, intent)
      .then(() => setComposerGeneration((generation) => generation + 1))
      .catch(() => {
        // Already surfaced via state.error by room.reply(); leaving the draft in place is the point.
      });
  }

  // Composer swallows Escape while state.pending is true, on purpose: there's no way to abort
  // a request already on the wire, so a "successful" Escape would leave an ambiguous "did it
  // send or not" state. Once not busy, Escape has one unambiguous meaning: discard the draft.
  function handleCancel(): void {
    setComposerGeneration((generation) => generation + 1);
  }

  // Failure already lands on state.error via room.decideWithLatest(), which leaves state.modal
  // alone so ConfirmDecision stays mounted showing it.
  function handleConfirmDecision(): void {
    onDecideWithLatest().catch(() => {});
  }

  // No composerGeneration remount here, unlike handleSubmit: on success state.modal itself
  // unmounts this Composer by taking the branch below out of the tree, and on failure this
  // exact instance must stay mounted with its typed values untouched.
  function handleStartThread(values: Record<string, string>, intent: MessageIntent): void {
    onStartThread(values.topic, values.details, intent).catch(() => {
      // Already surfaced via state.error; a postMessage failure here may have already opened
      // the thread it couldn't post into.
    });
  }

  return (
    <Box flexDirection="column">
      <Header state={state} you={you} />
      <Box flexDirection="column" marginTop={1}>
        {state.modal === "threadPicker" ? (
          // Ink has no z-index, so "renders over the feed" means swapping the overlay in for
          // Feed+Composer, not stacking on top of them; same for the confirmDecision and
          // newThread branches below.
          <ThreadOverlay
            threads={state.threads}
            activeThreadId={state.activeThreadId}
            readCounts={state.readCounts}
            onPick={onPickThread}
            onDismiss={onDismissModal}
          />
        ) : state.modal === "confirmDecision" ? (
          <ConfirmDecision
            message={latestMessage}
            authorName={latestMessage ? resolveName(latestMessage.author) : ""}
            busy={state.pending}
            error={state.error}
            onConfirm={handleConfirmDecision}
            onCancel={onDismissModal}
          />
        ) : state.modal === "newThread" ? (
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
            <Feed
              messages={state.messages}
              height={feedHeight()}
              offset={state.scrollOffset}
              resolveName={resolveName}
              identities={state.identities}
            />
            {isDecided && activeThread ? (
              // Composer is unmounted here rather than left up to fail on submit, so nothing
              // invites typing into a thread that's already decided. This banner is the only
              // place decision_message_id/decided_by render; the feed above still shows the
              // decision message itself like any other message.
              <Box borderStyle="round" paddingX={1}>
                <Text color="green">{"✔ "}{decidedBannerText(activeThread, state.messages)}</Text>
              </Box>
            ) : (
              <>
                {/* Loud, and above the composer rather than below it, because the
                    failure it reports is silent: a misspelled name routes to
                    nobody and the author walks away believing they were heard.
                    Never blocks the send — the message is already posted, and a
                    typo should not cost you the text you wrote. */}
                {state.unresolvedMentions.length > 0 ? (
                  <Box borderStyle="round" borderColor="yellow" paddingX={1}>
                    <Text color="yellow">
                      {"⚠ "}
                      {state.unresolvedMentions.map((name) => `@${name}`).join(", ")}
                      {" reached nobody"}
                      <Text dimColor>{" · check the spelling, then say it again"}</Text>
                    </Text>
                  </Box>
                ) : null}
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
      {/* Only rendered when neither Composer nor ConfirmDecision is on screen to show state.error itself. */}
      {!state.activeThreadId && state.modal === "none" && state.error ? (
        <Text color="red">{state.error}</Text>
      ) : null}
    </Box>
  );
}

// Owns only the Room lifecycle: create it, subscribe, close it on unmount, and hand whatever
// state comes out to RoomView.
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
      onScrollUp={room.scrollUp}
      onScrollDown={room.scrollDown}
      onScrollToBottom={room.scrollToBottom}
    />
  );
}
