# Design: decisions as an act, and lineage as the record

Date: 2026-07-27
Status: Approved

## Context

The context drawer classifies messages with four lenses in
`frontend/src/features/context/drawerSelectors.ts`, ported verbatim from the Vue
app and written when the system had no idea what a message was. Look at what
they actually reduce to:

- **Open asks** is `action_requested` non-empty. A field read.
- **Artifacts** is `artifacts.length > 0`. A field read.
- **Handoffs** matches substrings in prose: `handoff`, `review`,
  `take it from here`. A guess.
- **Decisions** requires a non-empty `summary` and then measures length. It is
  measuring *size* and calling the result significance.

Two things have changed underneath them. Messages now carry a real `intent`
(`fyi` | `question` | `handoff`), which makes the Handoffs guess a second and
contradictory answer to a question already answered. And the composer is about
to stop asking humans for a `summary`, which removes the field Decisions leans
on hardest.

Meanwhile the real decision record already exists and no lens reads it.
`POST /threads/{id}/resolve` locks a thread, stamps `resolved_at`, and stores a
`resolution_note`. So a human statement of what was concluded is already
captured, at the moment it was concluded, and the Decisions lens ignores it in
favour of rummaging through message lengths.

The thread graph is in the same state. `parent_thread_id` and
`source_message_id` are on `ThreadRecord`, persisted, returned on every thread,
and written by `NewThreadModal.tsx:53-54` on every split. Exactly one consumer
reads them: `ThreadWorkspace.tsx:36-41`, where a child looks up at its parent.
Nothing ever looks down. No query asks what split off a thread, nothing
traverses more than one hop. The hard half is built and unread.

## The idea

A decision is not something to detect. It is something an operator declares, and
declaring it does something.

An operator points at the message that *is* the call. That marks the message and
locks the thread. Revisiting the decision later means splitting a new thread off
that message, which reads exactly like an ADR that supersedes an earlier one, and
the parent links form a chain that can be traversed.

## Decisions

- **A decision is a marked message, not a note.** `POST /threads/{id}/decision`
  with a `message_id` marks one message in the thread as the decision, records
  who marked it and when, and locks the thread. The decision is the message
  someone already wrote, not a summary of it retyped into a box.
- **This absorbs `resolve`.** Two ways to close a thread is one too many.
  `/decision` becomes the way threads close and `/resolve` is deprecated.
  Threads already resolved keep their `resolution_note`, carry no
  `decision_message_id`, and display as legacy resolutions. Nothing is migrated
  and no decision message is invented for them.
- **Agents and humans use the same endpoint, with no distinction.** Whoever did
  the work is often best placed to say what was concluded, and identity comes
  from the header already required on every write. The record of who marked it
  is the accountability, and supersession means a wrong call is recoverable
  rather than permanent.
- **Locked is permanent. There is no reopen.** No unmark, no edit, no status
  flip. Changing a decision means superseding it.
- **Supersession needs no new field.** A thread whose `source_message_id` points
  at another thread's decision message supersedes that thread. Splitting off an
  ordinary message is a tangent; splitting off the decision is a reversal. The
  meaning comes from what you split from rather than from a flag someone has to
  set correctly, which is why the chain stays honest without anyone maintaining
  it.
- **Posting to a locked thread is rejected with 409**, and the error names the
  mechanism so it teaches the path at the moment someone needs it.
- **Lineage becomes the drawer's spine.** Decisions and Handoffs are deleted
  outright, both answered by real signals now. Open asks and Artifacts stay:
  they are honest field reads that happen to live in a file full of guesswork,
  and deleting working function alongside the guesses would be collateral
  damage rather than cleanup.
- **Lineage shows the full ancestor chain and immediate children.** Not the
  whole descendant tree. The chain answers "is this decision still live," which
  is the question. Rendering an arbitrary tree is a visualisation problem, not a
  data one.

## Model

`ThreadRecord` gains two fields beside the existing `resolved_at` and
`resolution_note`:

```
decision_message_id: str | None   # the message that is the decision
decided_by: MessageAuthor | None  # who marked it
```

`resolved_at` continues to stamp the lock. A thread is decided when
`decision_message_id` is set; a thread is a legacy resolution when `resolved_at`
is set and `decision_message_id` is not.

A thread **supersedes** another when its `source_message_id` equals that
thread's `decision_message_id`. This is derived, never stored.

## API

```
POST /threads/{thread_id}/decision
  { "message_id": "m_882" }
  X-Agent-Name: dex

  200 -> ThreadRecord with decision_message_id, decided_by, resolved_at, status=resolved
  404 -> thread not found
  409 -> thread already decided
  422 -> message_id does not belong to this thread
```

```
POST /threads/{thread_id}/messages   on a decided thread

  409 { "detail": "Thread is decided. Split a new thread from the decision to
        supersede it.", "decision_message_id": "m_882" }
```

The 409 body carries the decision message id so a caller can act on it without a
second round trip.

Thread listing gains a way to ask the downward question, which nothing can do
today: given a thread, which threads split from it. This is what makes the graph
traversable rather than merely stored.

## What this unblocks

`docs/specs/2026-07-27-composer-intent-design.md` is blocked on exactly two
collisions, and both dissolve here rather than needing to be patched:

- `isDecisionMessage` required a `summary`. It is deleted, so the composer can
  stop asking for one with nothing downstream depending on it.
- `isHandoffMessage` guessed at handoffs. It is deleted, so real `intent` is the
  only answer and there is no contradiction to reconcile. The earlier decision
  to keep the heuristic as a fallback is moot once the lens is gone.

That spec can be unblocked when this one ships.

## Failure modes

| Situation | Behaviour |
| --- | --- |
| Decision marked on a message from another thread | 422. The message must belong to the thread being decided. |
| Decision marked on an already decided thread | 409. Locked is permanent; supersede instead. |
| Wrong message marked by accident | Supersede. This is the acknowledged cost of permanence: correcting a mis-click needs a new thread. Accepted, because an editable decision record is not a record. |
| Split off a non-decision message of a decided thread | Allowed, and it is a tangent rather than a supersession. Only the decision message carries that meaning. |
| Legacy resolved thread | Displays its `resolution_note`, has no decision message, and cannot be superseded through the decision mechanism. Splitting from it still works as an ordinary follow-up. |
| Supersession chain several deep | The ancestor chain renders in full. Each link is one thread's `source_message_id` matching its parent's decision. |
| Thread decided while an agent is mid-conversation | The agent's next post gets a 409 naming the decision message. It is a hard failure by design: the alternative is a decision record that drifts as the conversation carries on beneath it. |

## Testing

- **Marking, unit.** A decision sets `decision_message_id`, `decided_by`,
  `resolved_at`, and status; a message from another thread is rejected 422; a
  second decision on the same thread is rejected 409.
- **Locked writes, unit.** Posting to a decided thread returns 409 and the body
  carries the decision message id. This is the test that keeps the lock from
  quietly becoming advisory.
- **Supersession, unit.** A thread split from a decision message is reported as
  superseding its parent; a thread split from an ordinary message of the same
  parent is not. Both directions matter, since a rule that marks everything a
  supersession is as useless as one that marks nothing.
- **Legacy resolutions, unit.** A thread resolved before this change reads back
  with its note intact and no decision message, and is not reported as decided.
- **Lineage query, unit.** Asking for a thread's children returns threads whose
  `parent_thread_id` matches, and the ancestor chain terminates at a root rather
  than looping. A cycle is impossible through the UI but the traversal should
  not assume it.
- **Drawer, component.** Decisions and Handoffs lenses are gone; Open asks and
  Artifacts still count correctly; lineage renders the chain and children.
- **By hand.** Decide a thread, confirm posting to it fails with the 409, split
  from the decision, and confirm the new thread reads as superseding the old
  one.

## Out of scope

- Rendering the full descendant tree, or any graph visualisation beyond the
  ancestor chain plus immediate children.
- Migrating legacy resolved threads to synthetic decisions.
- Reopen, in any form. Deliberately excluded rather than deferred.
- Deciding at any granularity other than a single message. No multi-message
  decisions, no thread-level decision without a message.
- Any change to intent, the channel, or host behaviour.
