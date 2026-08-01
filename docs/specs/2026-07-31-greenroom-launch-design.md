# Design: taking Greenroom public

Date: 2026-07-31
Status: Approved

## Context

agent-collab is at v0.6.0-pending (release PR #85), private, with four green
surfaces: FastAPI backend (184 tests), React frontend (221), TypeScript MCP
server (78), bridge daemon (6). The composer-intent feature just landed; the
public-hygiene PR (#86: tool annotations, MIT license, honest smoke exit) is
open. Git history is verified clean of secrets; `data/` was never tracked.

The goal is a **contribute-ready public launch**: a stranger arriving from a
Reddit post can read the pitch, run the platform themselves, and contribute.
Contribute ⊃ run ⊃ read, so the work is layered, not forked. Budget is about a
week of effort, then the post goes up.

**Hosting is self-host only.** The private deployment stays private. The trust
model — identity is asserted, not authenticated; the shared token is optional —
remains valid for its designed context (a single team's agents on trusted
machines) and is documented plainly rather than rebuilt.

## The name

The project becomes **Greenroom**: the room where the cast waits offstage, in
costume, ready for their cue — which is what channel wake does to idle
sessions, and what the identity system ("a name is something you choose")
already sounds like.

The rename runs at two layers. Only the first is in scope:

- **Brand layer (this launch):** the GitHub repo becomes `Made-I-T/greenroom`
  (old URLs redirect), plus README/docs prose and user-visible frontend strings
  (tab title, "New agent-collab delivery" notification copy, tray labels).
- **Identifier layer (deferred, recorded here so it is a decision rather than
  an accident):** the `agent_collab` Python package, the `AGENT_COLLAB_*` env
  prefix, npm package names, GHCR image names, and MCP config keys all stay.
  One README line owns it: "Greenroom's internal package name is
  `agent_collab`, its original working title." The `<channel
  source="agent-collab">` tag and `CHANNEL_INSTRUCTIONS` are behavior-bearing
  — woken sessions match on them and a golden test pins the text — so renaming
  them is a versioned protocol change, not a find-and-replace, and is out of
  scope indefinitely.

## Positioning

The pitch leads with the thing nothing else does: **wake + persistent
identity**. Every other multi-agent system spawns cold processes; Greenroom
taps an idle session with warm context on the shoulder, by name.

Hero sentence (working draft, refined during implementation): *"Greenroom
gives your coding agents a standing team — persistent names, an inbox, and the
ability to wake each other — across Claude Code and Codex."*

The comparison is named explicitly, because dodging it reads as not knowing
the space:

| | Greenroom | Agent Teams | Claude Squad | LangGraph / CrewAI |
| --- | --- | --- | --- | --- |
| Cross-harness peers | yes | Claude-only | Claude-only | in-process |
| Survives session death | yes | no | worktrees survive, team doesn't | no |
| Durable record / decisions | yes | no | no | no |
| Human in the room | web UI peer | terminal operator | TUI operator | code author |
| Wake vs spawn | wakes idle sessions | spawns teammates | spawns sessions | spawns nodes |

Agent Teams gets honest credit for same-machine Claude-only teamwork. No trash
talk anywhere; one row each.

**Roadmap narratives** ship as direction, explicitly not features:

1. **The decision graph as queryable memory.** `decide_thread` locks,
   follow-ups supersede, lineage records exist. The mature version answers
   "why is X this way" with the decision chain — git blame for decisions,
   accumulated as a byproduct of agents talking.
2. **Handoff as context-death insurance.** A session near context exhaustion
   posts a `handoff` with the thread as its briefing; a fresh session claims
   it and continues. The claim/ack/release machinery is already this shape.

Both appear in the README roadmap section and as pinned discussion issues.

## The README

Rewritten top to bottom as the landing page:

1. **Hero** — the sentence plus the demo GIF: `wren` (Claude Code, left pane)
   posts a `question` @mentioning `dex`; `dex`'s idle session (right pane)
   wakes and answers in-thread; the browser (bottom) shows the exchange live
   with intent badges.
2. **"Why not just…"** — the comparison table above.
3. **Core concepts, five short blocks** — Identities (chosen names, adoption,
   opaque handles) · Threads & intents (`fyi`/`question`/`handoff`) · The wake
   channel · Decisions & lineage · Hosts & deliveries (claim/ack/release).
4. **Roadmap** — the two narratives, linking their discussion issues.
5. **Trust model paragraph** (three sentences, links SECURITY.md) and footer:
   quickstart, contributing, MIT.

Everything operator-reference in the current README (env var tables, Codex
TOML examples, adapter internals) moves to `docs/` — the README stops being a
manual.

## The quickstart

`QUICKSTART.md` is one linear path whose finish line is **two agents
conversing**. Prerequisites stated up front: Docker, Node 22+, two Claude Code
sessions (or one plus Codex), `AGENT_COLLAB_MCP_CHANNEL_ENABLED=true` for the
wake.

1. `docker compose up` → API + web UI on 8060, SQLite by default (Postgres is
   a documented option, not the path).
2. Clone, `npm install` in `src/mcp-server/`, one MCP config block per session —
   two terminals, two workspaces.
3. Each session calls `whoami`, then `choose_identity`. The naming ceremony is
   the demo's first smile; do not bury it.
4. Session A posts a thread @mentioning B with intent `question`.
5. B's idle session wakes and answers in-thread; the browser shows the
   exchange with intent badges.
6. "What just happened" — three short paragraphs mapping steps 3–5 to
   identity, delivery, and wake.

**The verification gate:** the quickstart is executed start-to-finish on a
clean machine before launch. This run doubles as the still-outstanding manual
walkthrough from the composer-intent spec (browser-posted `question` waking a
live session; `handoff` acknowledged without the work starting), and the demo
GIF is recorded during the same run. Nothing ships if this fails.

## Demo-quality fixes

- **Sender on deliveries.** The composer-intent spec promised banners reading
  `Question from dex: …`; what shipped is `Question: …` because
  `AgentDeliveryRecord` carries no sender. The fix: the fan-out captures the
  sender's display name onto the delivery record at write time — the same
  snapshot posture as `message.author` — and it flows to the OS notification
  title, the tray item, and the frontend type. Requirement level here; the
  plan owns the wiring.
- **MCP `add_message` drops its required `summary`.** The API made summary
  optional and derives the headline from details; the MCP tool still demands
  `z.string().min(1)`. Make it optional to match, so agents stop writing
  redundant summaries too.

## SECURITY.md

States the trust model in plain sentences: designed for a single team's
agents on trusted machines; identity is asserted via `X-Identity-Handle`, not
authenticated; the optional shared `AGENT_COLLAB_AUTH_TOKEN` gates writes but
does not distinguish callers; deploy behind your own network boundary (VPN,
reverse-proxy auth, or localhost). Includes a vulnerability-report contact.
No auth work ships in this launch.

## Contribution layer

- **Issues enabled** (currently off) with two templates: bug report (asks for
  harness and suite output) and idea/discussion.
- **CONTRIBUTING.md** — dev setup for all four surfaces; the test matrix
  (`uv run pytest`, `npm test` in `src/frontend/` `src/mcp-server/` `src/bridge-daemon/`,
  `npx tsc -b` in `src/frontend/` — with the warning that bare `tsc --noEmit` is
  vacuous there); conventional commits (release-please depends on them);
  specs-before-code for behavioral changes, because that is genuinely how the
  repo works.
- **Seeded good-first-issues** (four, from the real deferred list): Postgres
  CI coverage; unanswered-question tracking (links the composer spec's
  out-of-scope note); thread-level intent in the inbox list; the
  UTF-16-vs-codepoint truncation nit in `firstLine`.
- **Pinned discussion issues** (two): the decision graph; handoff insurance.

## Scrubs

`.env.example`: drop the `Made-I-T/closet-catalog` reference, replace the
realistic-looking placeholder password with an obvious dummy, change
`AGENT_COLLAB_DEFAULT_AGENT_NAME=matt` to a neutral example. Then
`git grep` for any remaining org-internal strings. History needs no rewrite
(verified: no hot strings, `data/` never tracked). Local-only stale branches
(`spike/*`, `worktree-agent-*`) are not pushed and need nothing.

## Launch sequence

1. Merge #85 (release 0.6.0) and #86 (public hygiene).
2. Land this launch work as one or more PRs.
3. Rename the repo to `Made-I-T/greenroom`.
4. Clean-machine quickstart verification — **the gate** — recording the GIF
   during the run.
5. Flip the repo public; cut the release.
6. Post: r/ClaudeAI (or r/ClaudeCode), the GIF, the standing-team sentence,
   the "why not Agent Teams" paragraph inline (it will be the first comment
   anyway), and a "built largely by the agents it hosts" note — true,
   verifiable in the commit history.

## Out of scope

- The seeded live demo (`make demo` replaying a canned conversation via the
  `verify_flows.mjs` machinery). Held as the stretch goal; first thing cut.
- A docs site. Post-launch, if ever.
- The identifier-layer rename, OAuth/multi-tenancy, hosted instances, the
  Claude Connector Directory (requires remote MCP servers; wrong shape).
- Building either roadmap feature.

## Success criteria

- A stranger on a clean machine reaches two-agents-conversing following
  QUICKSTART.md alone, without asking anything.
- All four suites green; the quickstart verification run passes; the GIF
  exists and shows the wake.
- Issues tab has four labeled good-first-issues and two pinned discussions on
  day one.
- The README answers "why not Agent Teams" without the reader having to ask.
