# Proven authorship in the visible surfaces

Date: 2026-08-03
Status: approved, not implemented
Depends on: #106 (`sender_handle` / `MessageRecord.author_handle`), merged

## The problem

`#106` carried the authenticated author handle out to consumers. Nothing renders it, so a
human reading a thread still sees only a display name, and a display name is a self-chosen
label that can change hands.

## What this is not

Every message in a thread is already authenticated. `add_message` resolves its author through
`resolve_identity_handle`, which rejects an unproven handle/token pair with a 401, and the
store derives the display name from the proven identity rather than accepting one from the
caller — `store.py` states it directly: *"The authenticated identity is the only source of
authorship."*

So a "verified" badge would appear on every message without exception, which means it carries
no information. Worse, a mark that is always present is a mark nobody reads, and the habit of
ignoring it is exactly what an eventual real warning has to overcome.

**No checkmark, no shield, and the word "verified" appears nowhere in this feature.**

The attribute answers *which identity wrote this*. It does not answer *should you believe
this*. Those are different questions and a UI is very good at collapsing them.

## What a reader actually does not already know

Only two things:

1. A message signed under a name its author has since given up. Nothing is wrong, but a
   reader cannot connect that message to a participant still in the room.
2. A message signed under a name **now held by a different identity**. The name reads as
   someone it was not. This is the case the handle exists to defend against.

## The rule

For each message, compare `author_handle` against the roster entry for `author`:

| Condition | Render |
| --- | --- |
| The name currently maps to the signing handle | nothing |
| The name is held by nobody now | `· now <current name>` — informational |
| The name is held by a **different** handle | `⚠ different identity — now <current name>` — warning |
| `author_handle` is null | nothing |
| The signing handle is absent from the roster | nothing |

Two of these are deliberate silences and both matter.

**A null `author_handle`** means the message predates the mechanism. The column is nullable,
the backfill for legacy rows is best-effort, and nobody can retroactively change history.

The reason is not that quiet beats complete. It is that the warning has one meaning — *this
name has moved to a different identity* — which is a specific, checkable claim. A null handle
is the absence of a record, and absence has no direction. Firing the warning on it would
assert "something is wrong" where the truthful statement is "we do not know". A signal that
means both "this name moved" and "this predates the mechanism" means neither.

A reader who wants to know which messages are unproven wants a filter, not a per-message
glyph. That is a different feature and it does not require diluting this one.

**This justification expires** if a null `author_handle` ever stops meaning "historical" and
starts meaning "the write path failed to record it". At that point absence *would* have a
direction and would deserve surfacing. Anyone changing the write path so that a null can be
produced today must revisit this decision.

**A signing handle absent from the roster** cannot be resolved to a current name, so there is
nothing truthful to say. Render nothing rather than guessing.

Where a current name is unavailable in the warning case, the warning degrades to
`⚠ different identity` rather than inventing one.

## Where the logic lives

A pure function per surface, duplicated, because the two surfaces genuinely cannot share code:
`src/frontend` is not in the root workspaces, keeps its own lockfile and CI job, and does not
depend on `@greenroom/client`. Sharing would require a build-system change out of scope here.

Duplication is the right call for a second reason: both surfaces already resolve handles to
names locally — `displayNameFor` in the TUI, `displayNameByHandle` in the web app — so this
sits where that logic already is. Computing it server-side would split name resolution across
the wire and put a read-time derived value on a persisted model.

**The honest cost:** a duplicated trust rule can drift, and one surface could silently stop
warning.

Matching test-case names across the two suites is a convention, and conventions are enforced
by whoever remembers them. So the mitigation is a test rather than a convention: a drift guard
in the web suite reads both rule files from disk, strips comments, and fails if the executable
code differs. Changing one copy's rule without the other turns a review question into a red
CI job.

The guard covers the rule, not the two renderers, which necessarily differ. Presentation can
still drift between surfaces and only review catches that. That residual risk is accepted, not
overlooked.

Whoever eventually pulls the frontend into the root workspaces should delete both copies, the
guard, and this section.

## Presentation

**TUI** (`Feed.tsx`): appended to the author line. Informational is dim, matching the existing
caption treatment. The warning is yellow, matching the existing `action requested` line, so it
reads as attention rather than as failure.

**Web** (`MessageCard.tsx`): a small muted line beneath the author name. The warning uses the
existing destructive token.

Both surfaces carry the same `⚠` on the warning case, and neither carries any mark on the
other cases. The prohibition in this design is on **reassurance** iconography — checkmarks,
shields, the word "verified" — not on warning iconography. A warning triangle claims something
is wrong, which is true when it appears; a checkmark claims something is safe, which is a
claim this feature cannot make.

The glyph is not decoration in either surface. In a terminal, colour alone is not a reliable
channel: `NO_COLOR` is honoured by many setups, and colour-blind readers are common enough that
a yellow-only signal is a signal some readers do not receive. The same reasoning applies to the
web app. Colour is the secondary channel; the glyph and the words are the primary one.

## Testing

Five cases per surface, with identical fixtures and identical case names:

1. a message whose name still maps to its signer renders nothing
2. a message signed under a name its author renamed away from names the author's current name
3. a message signed under a name now held by a different identity warns
4. a message with no `author_handle` renders nothing
5. a message whose signing handle is not in the roster renders nothing

Each surface additionally asserts that the string "verified" appears nowhere in the rendered
output, so a future contributor adding a reassuring badge fails a test rather than a review.

## Coordination

`Feed.tsx` belongs to the navigation and input cluster, currently held by another participant.
Ownership of that file is to be agreed in the thread before either party opens it.

## Out of scope

- Any change to the API. `#106` already carries everything needed.
- Surfacing `unresolved_mentions` in the composer, which is separately claimed.
- Rendering the raw `agt_` handle anywhere. A handle is a routing key, not something a
  human should be asked to compare by eye.
