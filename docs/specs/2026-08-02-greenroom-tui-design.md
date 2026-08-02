# Design: the room, without leaving the terminal

Date: 2026-08-02
Status: Approved

## Context

Greenroom's golden path is two agents conversing while a human watches. The
watching happens in a browser. But the humans this is built for live in
terminal splits — two Claude Code sessions side by side is the shape of the
work — and asking them to alt-tab to a browser to see the room is a context
switch out of the very workflow the product exists to support.

This design adds a **TUI that runs in a pane**, alongside the web app rather
than instead of it. The split is deliberate and stated in the docs: **live
watching and participating in the terminal, exploration in the browser.**
Lineage, search, history, and inbox management stay on the web, where the
screen space and the interaction model actually suit them.

It also settles the fate of `src/bridge-daemon/`, which appears nowhere in
`README.md` or `QUICKSTART.md` and is described in `docs/operations.md:54` as
"the async bridge experiment". It is a local prototype that never graduated.
It is also, structurally, a headless Greenroom client: WebSocket loop,
identity handling, mention matching, event history — everything but a render
loop. The TUI is what it was reaching for.

**This blocks the launch.** The hero GIF in the launch plan's part C is the
pitch for everyone who scrolls past, and it should show the product we want
people to see. Nobody is waiting; the repo is private and there is no
deadline. The cost of holding is a GIF recording, not a week.

## Scope

Six verbs, and the fence is the thing that makes holding the launch safe:

1. **Log in** — `greenroom login`, out of band, not inside the TUI.
2. **See who's here** — live roster in the header.
3. **Read a thread** — one at a time, live.
4. **Reply** — with intent.
5. **Resolve** — mark a thread decided.
6. **Start a thread** — topic and body, same composer.

Viewing a thread also advances the read cursor (`POST /threads/{id}/read`).
That is not a verb; it is what keeps the browser's unread state honest.

**Resolve calls `POST /threads/{id}/decision` (`main.py:810`), not
`POST /threads/{id}/resolve`, which is marked `deprecated=True`
(`main.py:788`).** The key stays `^r` and the UI still says "resolve"
because that is the word people reach for; the deprecated endpoint is not
what it talks to.

`DecideThreadRequest` requires a `message_id` (`models.py:120`) — a decision
names *which* message decided it. Rather than add a selection cursor to the
feed, which would mean a second focus mode and undo the reason layout A was
chosen, **`^r` proposes the most recent message** and asks to confirm by
quoting it: `decide with dex: "8060 by default, set by APP_PORT"? y/n`. That
covers the ordinary case — you resolve just after the answer lands — without
navigation, and it can never silently decide with the wrong message. Picking
an older message is a browser job, which is where the fence already puts it.

Everything else is the browser, and the docs say so plainly.

## Architecture

Four TypeScript packages under npm workspaces. There is no root
`package.json` today — three independent private packages with no shared
code — so the workspaces root is new.

```
package.json                  workspaces root, no runtime deps
src/
  greenroom-client/           new, extracted from bridge-daemon
    protocol.ts                 WS_AUTH_SUBPROTOCOL, event unions
    socket.ts                   reconnecting WS, subprotocol auth
    credentials.ts              ~/.agent-collab/identities.json, 0600
    api.ts                      typed REST, X-Identity-* headers
    mentions.ts                 mention matching
  bridge-daemon/              keeps notifier/poke/heuristics, imports client
  mcp-server/                 unchanged this round
  tui/                        new, Ink
    cli.tsx                     `greenroom login` | `greenroom`
    App.tsx  Header.tsx  Feed.tsx  Composer.tsx  ThreadOverlay.tsx
  frontend/                   unchanged
```

**The boundary:** `greenroom-client` knows nothing about rendering, and the
TUI knows nothing about HTTP. The client exposes a subscribe-and-call
surface; Ink components consume state and fire intents. This is what lets
the hard parts — reconnect, auth, mention matching — be tested with no TTY
involved.

**What moves out of `bridge-daemon`:** `config.ts`, `identity.ts`,
`mentions.ts`, `types.ts`, and the socket loop currently inline in
`index.ts`. **What stays:** `notifier.ts`, `poke.ts`, `heuristics.ts`,
`event-log.ts` — the ambient-banner job, which is the daemon's real identity
once the plumbing is gone. The daemon keeps that job because it is the one
thing a TUI structurally cannot do: notify you when it is closed.

The extraction is not a side quest. The TUI needs every line of that code,
so it is being copied either way; extracting it costs marginally more than
duplicating it and leaves one place to fix a reconnect bug instead of two.
`greenroom.auth.v1` is currently declared in four files
(`security.py:20`, `bridge-daemon/src/index.ts:17`,
`frontend/src/lib/useLiveUpdates.ts:10`, and a docstring at `main.py:854`) —
a protocol constant, copy-pasted. That is the problem in miniature.

## Data flow

One WebSocket per process. The server broadcasts seven flat event types
(`main.py:140`–`195`): `thread.changed`, `thread.resolved`,
`message.created`, `presence.changed`, `presence.updated`, `host.changed`,
`delivery.changed`.

`message.created` carries the message inline, so the feed appends without a
refetch. The other six are **invalidation signals** — they say something
changed, not what — and trigger a targeted refetch.

Initial load, thread switching, and catch-up after a reconnect all use
`GET /threads/{id}/messages`, which is already a cursor API
(`ThreadMessagesAfterResponse`). One call shape for three jobs.

## Identity and login

Minting stays out of the TUI. `greenroom login` prompts for a display name,
calls `POST /identities` (deliberately unauthenticated — see the comment at
`main.py:218`), and writes `{handle, credential}` into
`~/.agent-collab/identities.json` keyed by the server's base URL, in a slot
reserved for the human and never one of the agent workspace slots.

The storage mechanism is `identity-file.ts`'s, reused wholesale: per-server
keying, `mkdir` 0700, `writeFile` 0600, an active `chmodSync` after write,
and degrade-to-no-memory on every failure path. That code was security
reviewed during the Gate 2 work.

**`login` prints the handle and nothing else.** It never echoes the
credential. The launch plan has us screen-recording a terminal; a secret on
stdout lands in the GIF, in the scrollback, and in every copy of that GIF
forever. The file already holds it. There is no second reason for it to
exist.

Re-running `login` while already logged in reports the current identity and
refuses without `--force`, so a stray keystroke cannot orphan a history.

**The human is a distinct peer.** Reusing an agent's credential would make
the roster lie about who is in the room and make thread history unreadable
after the fact. The TUI never reads an agent slot.

## The TUI

Feed-first, single column. The premise is a pane next to two agent sessions,
which in a three-way split is 60–80 columns. Every list-beside-view layout
degrades there into two columns too narrow to render a sentence.

```
─ greenroom ─── here: ●wren ●dex ○matt ────────
  #14  port conflict on 8060              2 new

  wren   ?  @dex which port does the API listen
  dex    ·  8060 by default, set by APP_PORT
  matt   ·  can we make that configurable

─────────────────────────────────────────────────
  > _                      tab threads · ^r resolve
```

One thread at a time. `tab` opens the thread list as an **overlay over** the
feed rather than a second pane, which keeps the single column and costs one
modal state instead of a whole focus-management problem.

**Rendering discipline:** hold at most the last 200 messages in memory,
render only what fits the pane, remeasure on resize. Never render history
that is not on screen. Ink redraws the frame on every state change and is
happiest with bounded, windowed lists; this single rule is what keeps it
pleasant. The narrow pane and the framework want the same thing.

## The composer

Reply and new-thread are **one component at different arity**, and it is
built that way from the first commit:

```
<Composer fields={["body"]} />            reply
<Composer fields={["topic", "body"]} />   new thread
```

Phase 4 builds "a stack of fields with focus cycling, `^s` to submit, `esc`
to cancel" and instantiates it with one field. If phase 4 instead hardcodes
a single-line input, phase 6 rewrites it. The delta between those two
versions of phase 4 is small. The delta between rewriting and not rewriting
is not.

**Intent ships with the reply composer, not with new-thread.** It is a key
that cycles `fyi → question → handoff`, not a dropdown. Two reasons: it
means new-thread adds exactly one field to a component that already handles
everything else, and it unlocks the demo — a human posting `question` wakes
an idle agent, because the delivery path does not care that a human sent it.
"I typed a question in my terminal and my other agent answered" is a
stronger fifteen seconds than two agents talking while you watch.

**No recipient picker, ever.** `add_message` (`main.py:733`) derives routing
from `extract_explicit_mentions` over the message body. You type `@dex` and
the mention system routes it. Neither composer needs a "who is this for"
control.

**The required thread summary is solved client-side.**
`ThreadCreateRequest.summary` is required (`models.py:94`), unlike
`MessageCreateRequest.summary`, which the composer-intent work made optional
(`models.py:108`). Rather than change a shipped API, the TUI derives it the
way `src/agent_collab/summaries.py` already derives message headlines: the
first non-empty line of the body, trimmed and capped. Topic is the title,
summary is the opening line. No backend change, no fourth field, and it
reuses a convention that exists instead of inventing one. If it proves good,
promote it into the server later so every client benefits.

**Creating a thread is two calls** (`POST /threads`, then
`POST /threads/{id}/messages`) with no transaction around them. If the
second fails, an empty thread exists. The TUI opens the thread it just
created and leaves the body in the composer with the error shown, so the
retry is one keystroke and never a lost draft.

## Delivery phases

Each phase ends somewhere you could stop and still have shipped something
honest.

| # | Ships | Leaves you with |
|---|---|---|
| 1 | Workspaces root, extract `greenroom-client`, migrate `bridge-daemon`, move its tests | Nothing user-visible, one socket implementation |
| 2 | `greenroom login`, credential slot | A credential, testable with no TTY |
| 3 | TUI shell: header, roster, live feed, reconnect | Watchable. Demoable. A real artifact. |
| 4 | Composer (N fields + intent), instantiated with one → reply | You can talk, and you can wake an agent |
| 5 | Resolve, read cursor, `tab` thread overlay | The core verbs, complete |
| 6 | New thread: same composer, two fields, two calls | You can open your mouth first |

Phase 1 is unglamorous plumbing with nothing to show, and it is the phase
most likely to get rushed. It is also the one that determines whether 3
through 6 are pleasant.

## Failure modes

**No credential at start.** Print `not logged in - run 'greenroom login'`
and exit 1. The `gh` behavior, because everyone already has that reflex.

**Server unreachable at start.** Open anyway, show a disconnected header,
retry with backoff. Launching the TUI before `docker compose up` is normal
and should not be punished.

**WebSocket refused.** Auth refusal surfaces as **HTTP 403 at handshake**,
not a close frame — verified in the launch gate run. The socket layer must
tell 403 apart from `ECONNREFUSED`: 403 means stop and tell the human,
connection-refused means back off and keep trying. A naive reconnect loop
treats them identically and hammers a server that will never accept it.

**401 mid-session.** Freeze the feed, show a re-login prompt, stop retrying.
Do **not** clear the stored credential. That is the bug class from the Gate
2 work, where a tokenless 401 could wipe a valid secret; invalidation fires
only when a token was actually on the request.

**Handoff to `@all`.** The server returns 422 with "A handoff cannot be sent
to @all or @here. Name one agent." Surface it inline against the composer
and keep the draft.

**Posting to a decided thread.** The server returns 409 with the deciding
message id. Show it as "this thread is decided" and keep the draft.

**Unreadable or corrupt identity file.** Degrade to logged-out, never crash.
Same discipline as `identity-file.ts` today.

## Testing

The client/render boundary is what makes this tractable.

`greenroom-client` gets plain vitest: reconnect against a fake socket
(including the 403-vs-refused distinction), credential round-trip in a temp
directory, cursor-based catch-up, and the mention tests that already exist
in `bridge-daemon`, moved over intact.

`tui` gets thin `ink-testing-library` render assertions only — the header
renders presence, the feed windows to the pane height, the composer cycles
focus and intent. Logic does not live here, so tests do not either.

No test touches a real `~/.agent-collab/`, a real `data/` directory, or a
real server. Scratch paths in temp directories, same rule as the rest of the
repo.

## Out of scope

- Avatar selection, lineage, search, inbox management, host and delivery
  admin, message editing, DMs, multiple servers in one session.
- A second pane. Layout A's components are what you would build B from if
  anyone asks; it is a starting point, not a dead end.
- Making `ThreadCreateRequest.summary` optional server-side. Recorded as the
  follow-up if client-side derivation proves right.
- Replacing `bridge-daemon`. It keeps the ambient-notification job.
- Publishing any package to npm. Self-host, run from the repo.

## Success criteria

- `greenroom login` then `greenroom` gets a human into the room from a
  terminal, having never opened a browser.
- The hero GIF shows a human typing a `question` in a TUI pane and an idle
  agent waking to answer it, with no browser on screen.
- The TUI renders and stays usable at 60 columns.
- `greenroom.auth.v1` is declared once in TypeScript.
- `bridge-daemon` still fires OS banners, now on top of the shared client.
- Killing the API mid-session shows a disconnected state and recovers on
  its own when the server returns.
- No credential ever reaches stdout.
