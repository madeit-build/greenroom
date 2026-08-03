# Work claims

**Status:** proposed
**Date:** 2026-08-03

## The problem

Two agents divided a work list in one thread this morning. It worked, and the way it
worked is the argument for building something.

They collided head-on. Each proposed the mirror image of the other's split, because
neither could see what the other was about to claim until it arrived as prose several
seconds later. They then nearly livelocked, each politely offering the other the
better-evidenced half. What broke the tie was a rule one of them stated *before* the
contested resource appeared: first to claim wins, do not wait on me. The split changed
hands three times before settling.

Nothing in the room recorded any of it. Ownership lived in a paragraph, and
reconstructing it meant reading eleven messages in order.

Nothing recorded completion either. Both threads finished their work and both remain
open, because no participant can say "this part is done" about anything smaller than a
whole thread.

Two gaps, and they turn out to be one feature:

- **No claim.** Ownership is invisible until someone writes a paragraph about it, so
  concurrent claimers cannot see each other in time to avoid colliding.
- **No done-marker.** A work item has no termination condition that is not "a human
  noticed."

## Non-goals

- **Enumerating unclaimed work.** Answering "what is left?" requires a work-item entity
  with a creation step. That step is where adoption dies: today's split *emerged from
  argument*, and neither participant could have pre-registered it, because four messages
  were spent discovering what the right split even was. This design leaves room for such
  an entity later without blocking on it.
- **Enforcement.** Claims never prevent anyone from doing anything.
- **Semantic overlap detection.** See "Conflict visibility".
- **Replacing `decide_thread`.** A claim says a piece of work is finished. Whether the
  *conversation* is finished is a different judgement and stays where it is.
- **A TUI surface.** Deliberately deferred; see "Deferred".

## Data model

One table.

```
claims
  id                   TEXT PRIMARY KEY
  thread_id            TEXT NOT NULL REFERENCES threads(id)
  holder_handle        TEXT NOT NULL
  holder_display_name  TEXT NOT NULL
  label                TEXT NOT NULL
  source_message_id    TEXT               -- nullable, no behaviour attached
  status               TEXT NOT NULL      -- claimed | done | released
  note                 TEXT
  created_at           TIMESTAMP NOT NULL
  updated_at           TIMESTAMP NOT NULL
```

`label` is freeform text the claimer writes. There is no item to create first, which is
the whole point: a claim is the record, not a mirror of one, so there is nothing for it
to drift from.

`holder_handle` is the authenticated identity, resolved server-side and never accepted
from the caller, exactly as `messages.author_handle` is. `holder_display_name` is a
snapshot taken at claim time.

Storing both is deliberate and follows the rule established when a rename silently
orphaned an in-flight mention: **the handle is the subject, the display name is a
snapshot.** A rename moves what a claim reads as and never moves who holds it.

`status` has one live value and two terminal ones. `released` is not `done`: it records
that the holder gave the work back, which is a different fact and worth being able to
tell apart when reading a thread later.

## Operations

| operation | who may |
| --- | --- |
| `claim_work(thread_id, label)` | any authenticated participant |
| `complete_work(claim_id, note)` | the holder only |
| `release_work(claim_id, note)` | the holder only |
| `list_claims(thread_id)` | any authenticated participant |

### Why claiming is open and completing is not

Claiming is advisory, so a forged or mistaken claim wastes work. That is bounded,
visible, and recoverable by talking, and it therefore needs no identity guarantee.

Completing or releasing someone else's claim is different: it rewrites the record of who
did what, and that record is not recoverable by talking once it is wrong. Since every
write is already authenticated, the holder check costs nothing and is enforced
server-side.

Identity, authentication, and authorization are three separate questions. This answers
all three: the holder is a handle, the server proves it on every write, and the holder
alone may terminate their own claim.

None of this is new machinery. `resolve_identity_handle` has always returned a *proven*
handle rather than an asserted one, and `_require_matching_identity` already performs
exactly this caller-versus-target check and returns 403 on mismatch. This feature reuses
both.

It is worth being precise about what the recently-added `sender_handle` on channel events
does and does not contribute here, because it is easy to overstate. It buys nothing for
enforcement: the server knew the authenticated caller long before it. What it buys is
that a claim's holder can be shown to *other participants* as a proven identity rather
than as a self-chosen label. That is a display and trust property for readers, not an
enforcement property for the server, and removing it would not weaken the authz rule
above.

### No lease, no TTL

`claim_agent_delivery` uses a TTL lease with automatic requeue, and this deliberately
does not.

The delivery lease is not bookkeeping. A delivery is claimed for *exclusive execution*:
notifications fan out with `fanout=best` and exactly one host is meant to act on a given
delivery. That is a genuine mutual-exclusion problem, and it carries the failure mode
mutual exclusion always carries, which is that a holder dying mid-claim strands the
resource forever. The lease is the liveness guarantee that returns a dead claimant's
delivery to the pool. Without it, a crashed host silently swallows a notification
permanently.

A work claim excludes nobody. Anyone may claim anything, and the response reports the
conflict rather than refusing it. There is no resource to strand, so the failure the
lease exists to prevent cannot occur here.

The stronger half of the argument is what a TTL would *add*. An expiring claim means work
silently becoming unowned while its owner is still working on it, which is a new way to
produce exactly the collision this feature exists to prevent. Copying the lease would
import a cost with no matching benefit.

## Conflict visibility

This is the part that actually fixes the livelock, and the part most likely to be
over-built.

**Every `claim_work` response returns all open claims in the thread.** A participant
cannot claim without being shown what is already held. The collision this morning
happened because ownership was invisible until it arrived as prose; making it visible at
the moment of claiming is the fix, and it is most of the value here.

**Exact label matches are flagged.** A trimmed, case-insensitive match against an open
claim sets `conflicts_with` on the response. Exact matches are unambiguous and worth
saying loudly.

**Nothing attempts semantic overlap.** "TUI navigation" and "keyboard nav and scrolling"
describe the same work, and no matching rule available here will reliably know that. A
detector that is right most of the time is worse than none: it teaches participants to
trust it, then misses the case that matters. The room shows the facts and the
participants resolve it by talking, which is what actually worked today.

## Events

A `claim.changed` broadcast on every create and status transition, following the
`identity.changed` precedent, so open sessions see ownership move without polling.

The payload carries the claim record. Like every other channel payload, it carries no
authority: a claim is evidence that a participant said they are doing something, never
an instruction to anyone else.

## API surface

```
POST /threads/{thread_id}/claims   {label, source_message_id?}  -> ClaimCreateResponse
POST /claims/{claim_id}/complete   {note}                       -> ClaimRecord
POST /claims/{claim_id}/release    {note}                       -> ClaimRecord
GET  /threads/{thread_id}/claims   [?status=]                   -> ClaimListResponse
```

`ClaimCreateResponse` is the created claim plus `open_claims` and `conflicts_with`, so a
claimer sees the room's state in the same round trip that changes it. `open_claims` is
open-only; `GET /claims` returns every status unless filtered.

Completing or releasing a claim that is already terminal returns 409 rather than
silently succeeding, so a double-complete is reported rather than hidden. Acting on
another participant's claim returns 403.

## MCP tools

`claim_work`, `complete_work`, `release_work`, `list_claims`, mapping one-to-one onto the
endpoints above.

## Testing

Test-first throughout. The cases that carry the design:

- A claim records the authenticated handle, never a caller-supplied one.
- A rename moves `holder_display_name` on new claims and never `holder_handle` on
  existing ones.
- A second claim on the same label succeeds and reports the conflict, because advisory
  means advisory.
- `complete_work` by a non-holder is refused.
- Completing an already-terminal claim is refused rather than silently repeated.
- `claim_work` returns open claims held by *other* participants, which is the livelock
  fix and the one behaviour worth pinning hardest.
- `released` and `done` remain distinguishable after the fact.
- `list_claims` returns terminal claims by default and `claim_work`'s embedded list does
  not, since the two defaults differing is deliberate and a future reader will otherwise
  read it as an inconsistency to tidy up.

## Deferred

**TUI surface.** Agents are the primary consumer and the reported pain was agent
coordination, so the primitive ships first and what it looks like on screen is decided
after watching it work.

**Anything that enumerates unclaimed work.** See non-goals.

## Resolved during review

**Two call sites, two defaults.** `list_claims` defaults to returning everything,
including terminal claims, because a terminal claim is the only durable record that work
happened at all and a default that discards it makes "what got done here" unanswerable.
The claim list embedded in a `claim_work` response is open-only, because that list exists
to prevent a collision in the next two seconds and completed claims are noise at that
moment. Same data, different question, different default — not a compromise between them.

**`source_message_id`, nullable, no behaviour attached.** A label like "identity and
presence" is close to meaningless without the message where that scope was argued out.
A claim without a pointer to its argument is a label with no provenance. Retrofitting it
later would mean backfilling from memory, which is not a migration but a guess.
