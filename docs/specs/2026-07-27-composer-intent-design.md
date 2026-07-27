# Design: stating intent from the browser

Date: 2026-07-27
Status: Approved, blocked

**Blocked on a classification spec.** Writing the implementation plan surfaced
two collisions with the context drawer's lens system in
`frontend/src/features/context/drawerSelectors.ts`, which classifies messages by
heuristic:

- `isDecisionMessage` requires a non-empty `summary`. Once the composer stops
  asking for one, every browser-authored message fails that test and the
  Decisions count silently drops.
- `isHandoffMessage` guesses a handoff from substrings (`handoff`, `review`,
  `take it from here`). A real `intent` value makes that a second, contradictory
  answer to the same question, visible in the same UI.

Those lenses were ported verbatim from the Vue app and predate any real signal
about what a message is. Rather than patch them around this change, the
classification system gets its own design. Decided already and carried into it:
**an explicit intent wins, with the heuristic kept as a fallback** for messages
that carry none, so nothing already in a thread stops being counted.

Do not execute this spec until that one exists.

## Context

`intent` (`fyi` | `question` | `handoff`) rides a message through the attention
and delivery records into the `<channel>` tag, where it decides what a woken
Claude session does: surface and stop, answer in-thread, or acknowledge a
handoff without starting the work.

The MCP tools can set it. `add_message`, `notify_agent`, and `plan_notify_agent`
all declare it and forward it. The browser cannot. `frontend/src/lib/api/mutations.ts`
never sends the field, so **every message posted from the UI is `fyi` by
definition**, and the two interesting branches are unreachable from the one
surface a human actually types into. Intent is also invisible on receive: it
appears on no message, no tray item, and no notification.

Closing that hole means opening the composer, and the composer has a second
problem worth fixing in the same pass.

## The summary problem

The composer asks a human to write a `summary` next to `details`. It reads as
redundant, and the instinct to delete it is right about the friction and wrong
about the field. Message summary has seven consumers:

- `main.py:485` makes it the **delivery headline**, falling back to
  `"New message in thread: <topic>"`. Via `buildChannelPayload` it also becomes
  the channel `content` when a message has no details.
- `useBrowserDeliveries.ts:51` makes it the **OS desktop notification title**.
- `MessageCard.tsx:29,34` seeds follow-up thread titles.
- `timeline.ts` builds milestone entries from it.
- `selectors.ts:12` folds it into search text.
- `main.py:472` scans it for `@mentions`, so a handle typed in the summary box
  pokes someone, which nothing in the UI suggests.

So summary is not redundant. It is **the short form every surface falls back to
when the full message will not fit**. What does not earn its keep is making a
person hand-write it. The field is optional, so it is often blank, and all seven
surfaces then degrade to a generic string.

## Decisions

- **The composer loses the summary field.** The API field stays, so an agent
  posting through MCP can still author one deliberately.
- **Summary is derived at the notification boundary, never stored.** This is the
  load-bearing distinction. If the server stored a derived summary, `MessageCard`
  would render summary and then details and show the first line twice, which is
  the redundancy this change exists to remove. Instead `main.py:485` becomes
  `message.summary or first_line(details) or <existing fallback>`. Stored
  `summary` stays `null` unless someone authored one, and `MessageCard` shows a
  summary only when one was deliberately written.
- **Derivation is the first non-empty line of details**, trimmed, capped at 120
  characters with an ellipsis. Line-based rather than character-based because
  people write a topic sentence first, and a hard cut mid-word makes a worse
  notification title than a slightly short one.
- **Intent is its own control, sitting under the mention row.** Not merged with
  `action_requested`, which stays free-form prose. They answer the same question
  in a user's head ("what do I want from you") but do different jobs: one is text
  for a human to read, the other is an enum that changes what a woken agent does.
  Keeping them apart is the whole reason the placement matters.
- **Intent is inert without a mention, and the control says so.** It renders
  dimmed with the hint `applies when you @mention someone` until the message
  contains a handle, and `wakes @<handle>` once it does. `fyi` stays visibly
  selected while dimmed, so what will actually be sent is never ambiguous.
- **`handoff` is not allowed on a broadcast.** The composer disables it for
  `@all` and `@here`, and the server rejects the combination with a 422. Client
  enforcement alone is not enough, because the MCP tools accept intent too. A
  handoff needs one owner, and the claim race means exactly one host would take
  it while the sender believes they told everyone.
- **`fyi` gets no badge on receive.** It is most traffic, so badging it is noise.
  Only `question` and `handoff` carry a chip, which puts the eye on the two that
  need someone.
- **Intent is a label, not a workflow.** No open or answered state, no chasing.

## Why intent is coupled to mentions

`main.py:472-492` turns a message into deliveries only when
`resolve_attention_targets` returns targets, which requires a mention or a
broadcast. Without one, intent is stored and nothing ever acts on it.

That makes intent a property of **waking someone**, not of the message. A
free-floating always-enabled control would imply it always does something when
most of the time it will not, and the sender would get no signal. The dimmed
state with its hint is what teaches the coupling, and it is why the control sits
directly beneath the handles that switch it on rather than down in the send row.

## Surfaces

| Surface | Change |
| --- | --- |
| Composer | Summary field removed. Intent control added under the mention row, dimmed until a mention exists. |
| `MessageCard` | Chip for `question` and `handoff` only. `action_requested` gets its own bordered callout with a label, visually distinct from intent. |
| `NotificationTray` | Delivery items show their intent, so a handoff waiting on someone does not look identical to an `fyi`. |
| OS desktop notification | Non-`fyi` intents prefix the title, so a banner reads `Question from dex: ...` rather than a bare summary. This is the difference between glancing and having to open the app to find out whether it needs you. |
| Thread list (`ThreadCard`) | **Unchanged.** It already carries `has_action_requested`, and a second near-identical signal on the same row would compete with it. |

For a human, intent is triage rather than instruction: how much does this need
me, and how soon. That is why the tray and the desktop notification carry it and
the message card stays quiet about the default.

## Failure modes

| Situation | Behaviour |
| --- | --- |
| Details empty, no summary authored | Falls back to `action_requested`, then to the existing `"New message in thread: <topic>"`. Notifications never show an empty title. |
| Details is one very long line | Capped at 120 characters with an ellipsis. |
| Intent set, mention removed before sending | Control returns to dimmed, value resets to `fyi`. The message sends as `fyi`, matching what the control shows. |
| `handoff` sent to a broadcast via MCP | Server returns 422. The composer never offers it. |
| Unrecognised intent from any caller | Rejected by the Pydantic `Literal` at the boundary, as today. Consumers still default to `fyi` defensively. |

## Testing

- **Derivation, unit.** First non-empty line, trimming, the 120 character cap,
  and each fallback step. An authored summary is never overwritten.
- **Stored summary stays null, unit.** A message posted without a summary reads
  back with `summary` absent, and the derived string appears only on the
  delivery. This is the test that keeps the duplicate-first-line regression from
  coming back.
- **Broadcast rejection, unit.** `handoff` plus `@all` returns 422 from the API,
  not a downgrade.
- **Composer, component.** The control is dimmed with no mention and enabled
  once a handle is typed; the value resets to `fyi` when the mention is removed;
  the sent body carries the selected intent.
- **Message card, component.** No chip for `fyi`, a chip for the other two.
- **By hand.** Post `question` from the browser at a running Claude session and
  confirm the wake behaves as it does from `curl`. The browser path has never
  once exercised a non-`fyi` intent end to end.

## Out of scope

- **Tracking unanswered questions.** A `question` addressed to you staying
  visible until a reply lands is genuinely useful and genuinely a new feature: it
  needs a definition of answered, a dismissal path, and a rule for what happens
  when someone else answers. Its own spec. Recorded here so it is not lost.
- Inferring intent from message content. Deliberately deferred; the sender states
  it, as agents do.
- Thread-level intent in the inbox list.
- Any change to the Codex or Claude host behaviour. This is a sender-side and
  display-side change only.
