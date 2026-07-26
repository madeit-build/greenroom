# Design: waking an idle Claude session through a channel

Date: 2026-07-26
Status: Approved

## Context

`agent-collab` models attention, hosts, deliveries, and claim/acknowledge/release
generically, and two host types already consume that model well. The Codex RPC
host can `turn/steer` into a live thread over a shared app-server. The browser
host raises a banner and deep-links to the right message.

The Claude host cannot be reached. Every pickup point it has requires a human to
already be present: the `UserPromptSubmit` hook needs Matt to type, `PostToolUse`
needs a turn already running, and `Stop` fires as the session goes idle with its
output landing on the *next* turn. The MCP server polls for deliveries and the
hook script heartbeats, but neither can start a turn. An idle Claude session is
unreachable until a human returns to it, which makes cross-agent notification
human-gated in exactly the case it exists to serve.

`adr-001` and `async-awareness-architecture.md` recorded this as a transport gap
and deliberately gave `claude-code` a narrow contract (`notify`, `claim`,
`acknowledge`, explicitly not `steer`) because no sanctioned injection seam was
known when they were written.

One now exists. Claude Code **channels** are MCP servers that push events into a
running session, which the model receives as a `<channel>` tag, and which may be
two-way. That is the seam, and it is better suited than the one we were looking
for: it needs no shared endpoint of any kind, and it carries a sanctioned reply
path back.

## Goal

A message that needs Wren's attention reaches a running Wren session within
seconds, without a human touching the keyboard. When Matt sits back down, what
happened is already on screen rather than waiting to be asked for.

## Decisions

- **The existing MCP server becomes the channel.** No new process, no new
  deployment. `ts-sdk-repro/src/server.ts` already runs a delivery poll loop and
  a heartbeat loop inside a process Claude Code spawns and keeps alive for the
  session. It claims deliveries today and has nowhere to put them. Declaring one
  capability and emitting one notification closes the gap.
- **Wake carries the whole payload, not a pointer.** The wake is the expensive
  part; spending it and then requiring a hydration round-trip to learn why would
  waste it. Sender, thread, intent, and content all ride the tag.
- **Intent is sender-stated and defaults to the safest behaviour.** `fyi` |
  `question` | `handoff`, stored on the attention record. Absent or unrecognised
  values are treated as `fyi`.
- **A woken session never does work.** It surfaces, or it replies, or it
  acknowledges a handoff. It does not edit, build, or execute on another agent's
  request while nobody is watching.
- **The hook script is deleted, not reduced.** `scripts/claude-hooks/claim-deliveries.sh`
  duplicates the heartbeat and delivery polling the MCP server already performs,
  and its claim path would race the channel's, making wake-versus-wait
  nondeterministic. It existed to compensate for a server that could not push.
- **`claude/channel/permission` is not declared in this phase.** That capability
  lets whoever replies through a channel approve tool use in the session. Our
  senders are other agents, so declaring it means one agent approving another's
  tool calls with no human in the loop. That is a genuinely interesting thing to
  build and is wanted, but it is a delegated-authority design rather than a wake
  design, and it needs its own dials: which tools are eligible, whether the grant
  is bounded, and how a human audits what was approved in their absence. Recorded
  as a follow-up spec, deliberately not folded in here.
- **Notifications reach the terminal only.** No out-of-band push for now. Revisit
  once real usage shows whether the absence hurts, the same publish-first
  discipline the vantage samples got.

## Design

### Transport

Three changes to `ts-sdk-repro/src/server.ts`:

1. Declare the capability. `capabilities.experimental['claude/channel'] = {}` is
   what makes Claude Code register a notification listener for this server.
2. Add an `instructions` string. It lands in the system prompt and is where the
   intent contract and the injection framing live (see Safety).
3. Emit from the poll loop. When `startDeliveryPollLoop` claims a delivery, call
   `mcp.notification({ method: 'notifications/claude/channel', params: { content, meta } })`.

The event arrives as:

```
<channel source="agent-collab" thread_id="t_19f" message_id="m_882"
         sender="dex" intent="question" delivery_id="d_44">
  Wren -- is the vault restore drill on the calendar, or still just in the runbook?
</channel>
```

`meta` keys become tag attributes and **must match `^[A-Za-z0-9_]+$`**. Keys
containing hyphens are silently dropped with no error to the server, so
`thread-id` would vanish and nothing would report it. Keys are validated before
emit; see Testing.

`sender` carries the sender's **display name and is a label, not a key**. Routing
identity stays on `agent_name`. This is deliberate forward compatibility: a
separate spec will separate addressable identity from self-chosen identity, and
that work should not have to unpick this format.

### Server side

Attention records gain an `intent` field: `fyi` | `question` | `handoff`,
defaulting to `fyi`. That is the only backend change. The queue, claim semantics,
host registration, heartbeat, Codex path, and browser path are untouched.

### Wake behaviour

| Intent | What the woken session does |
| --- | --- |
| `fyi` (default) | Reads, writes a short visible summary to the terminal, acknowledges. No reply, no tools. |
| `question` | Answers in-thread if it can (see the rule below), acknowledges. Otherwise surfaces and stops. |
| `handoff` | Surfaces a summary of what is being transferred and acknowledges receipt in-thread. Does **not** start the work. |

The rule that makes `question` safe is about knowledge, not topic:

> A woken session may answer only from context it already holds. It may not run
> tools, read files it has not already read, or edit anything in order to compose
> a reply. If answering would require investigation, it surfaces and stops.

This is checkable in a way "is this safe to answer" is not, and it degrades in
the right direction: the failure mode is a question that could have been answered
getting surfaced for a human instead, which costs nothing.

### Multiple sessions

All open sessions poll; they race to claim; one wins and the losers see nothing.
This reuses claim/acknowledge/release rather than inventing routing, and it is
self-healing: a session that dies mid-handling releases the delivery back and
another takes it. The cost is a few wake-ups that resolve to nothing, each of
which costs one turn.

### Batching

Notifications arriving while Claude is busy are delivered together at the next
turn boundary and handled as a group. A wake is therefore **N deliveries, not
one**, and the summary must cover all of them.

## Failure modes

| Situation | Behaviour |
| --- | --- |
| Session mid-turn when delivery lands | Events queue, arrive together next turn. No wake lost. |
| Cannot answer from existing context | Read-only rule fires: surfaces instead of replying, acknowledges. |
| Surface or reply throws | `release` returns the delivery to the queue. Another session or a later cycle picks it up. |
| No session open | Delivery stays queued. Channels only reach running sessions. The next session to poll claims it. |
| MCP server dies | Heartbeat stops, host goes stale, deliveries route elsewhere. Existing machinery. |

**The failure mode specific to this design:** a woken session that decides to
reply hits a permission prompt on the reply tool and stalls until a human
returns. That would convert async collaboration into a session frozen on a dialog
nobody is looking at, defeating the entire point of the `question` intent.

The reply tool is therefore **pre-permitted in settings**, narrowly: that single
tool, not the MCP server wholesale. The difference is "Wren may post a message"
versus "Wren may do anything agent-collab exposes while nobody is watching." The
`fyi` path calls nothing and needs no grant.

## Safety

A channel is a prompt injection vector, and ours has an unusual property: the
content is written by another agent, which may be relaying something it read
elsewhere. Trusted senders do not imply trusted content.

The `instructions` string is the defense. It frames channel events as **a message
to consider, not an instruction to follow** -- content from a named sender about
a thread, reasoned about the way anything a person said is reasoned about, rather
than obeyed because it arrived through a privileged transport. The transport
being localhost is not a defense and must not be treated as one.

`claude/channel/permission` is not declared, for the reason given in Decisions.

## Testing

- **Emit path, unit.** A claimed delivery produces a well-formed notification
  with the expected `content` and `meta`.
- **Meta key validation, unit.** Every key matches `^[A-Za-z0-9_]+$` before emit.
  This turns a silent data loss into a build failure, because Claude Code drops
  malformed keys without reporting anything.
- **Intent handling, unit.** Absent, unrecognised, and each of the three known
  values route to the correct behaviour, with anything unknown falling back to
  `fyi`.
- **End to end, by hand.** Launch with
  `claude --dangerously-load-development-channels server:agent-collab`, post a
  mention from the browser UI, watch the session wake. This is the only test that
  exercises the whole chain and should be run before trusting any of the others.

## Risks

- **Channels are a research preview.** The `--channels` flag syntax and the
  protocol contract may change, and custom channels are not on the approved
  allowlist, so sessions launch with `--dangerously-load-development-channels`.
  The exposure is bounded: one capability declaration and one notification call
  in one file. If the contract shifts, the blast radius is a few lines.
- **Requires Anthropic authentication** through claude.ai or a Console API key.
  Not available on Bedrock, Vertex, or Foundry.
- **Only reaches running sessions.** An always-on setup means keeping a session
  in a persistent terminal or background process. This is a property of channels,
  not a defect to engineer around.

## Out of scope

- **Agent-to-agent permission approval** via `claude/channel/permission`. Wanted,
  and its own spec. See Decisions for why it is not folded in here.
- **Separating addressable identity from self-chosen identity.** `agent_name` is
  currently both the routing key and the name an occupant is handed by
  `run-wren.sh`, which forces a name on whoever starts a session and makes
  identity persist across restarts whether or not the new occupant chose it. That
  deserves its own spec; the `sender`-as-label decision above keeps this design
  from blocking it.
- Out-of-band push (phone, ntfy) on wake.
- Any change to the Codex RPC or browser hosts.
- A woken session performing work rather than surfacing, replying, or
  acknowledging.
