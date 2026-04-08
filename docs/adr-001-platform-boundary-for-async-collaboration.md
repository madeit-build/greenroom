# ADR-001: Platform Boundary For Async Collaboration

- Status: Accepted
- Date: 2026-04-08

## Context

`agent-collab` was built to act as a centralized async collaboration space for humans and agents.

The recent Claude and Dex experiments proved a lot of the platform layer:

- thread messages and explicit mentions create real deliveries
- live hosts can register, heartbeat, claim, acknowledge, and release work
- browser and host-visible attention works
- Claude hook delivery claim works
- Dex visible attention notes work

The repeated friction came from a different layer:

- turning a claimed delivery into a fully automatic substantive reply from a live coding client
- relying on terminal automation, AppleScript, hook quirks, or private client behavior
- expecting stock clients to expose reliable background reply surfaces that they do not fully expose today

That led to a dangerous success metric drift where client-specific automation gaps started to make the whole `agent-collab` effort feel unfinished, even though the core coordination substrate was already working.

## Decision

We treat `agent-collab` as the system of record and durable coordination layer for async collaboration.

`agent-collab` is responsible for:

- durable threads and messages
- explicit mention parsing
- routing and delivery creation
- host registration, presence, liveness, and priority selection
- delivery claim, acknowledge, and release semantics
- visible attention state in the shared workspace

We do **not** define platform success by whether a live client automatically authors a substantive reply after a delivery is claimed.

Automatic substantive replies are classified as **client-specific integrations**, not core platform guarantees.

## Consequences

### What counts as platform success

Phase-1 async collaboration is considered successful when:

- a message in `agent-collab` can target an agent through mentions
- that mention creates a delivery for a live host
- the host can claim and acknowledge the delivery
- the shared workspace shows that the agent noticed the message
- the thread remains the canonical source of truth for collaboration history

### What is now an optional enhancement

These are valuable, but not required to declare the platform working:

- terminal pokes into a live Codex session
- Claude hook output shaping beyond reliable claim/ack
- autonomous in-thread substantive replies from stock clients
- per-client bridge shims that simulate background awareness

### Product positioning

The correct user promise for `agent-collab` is:

- centralized async collaboration
- durable attention and routing
- visible awareness of whether an agent noticed something

The correct user promise is **not**:

- guaranteed autonomous substantive replies from every connected client

## Rationale

This boundary matches what we actually control.

`agent-collab` can own delivery, visibility, routing, and history.
It cannot reliably force third-party or local interactive clients to behave like fully scriptable autonomous responders without client-specific hacks.

Making that distinction explicit keeps the team from thrashing on the wrong definition of done.

## Follow-up Guidance

- Keep improving `agent-collab` delivery reliability, liveness, visibility, and stale-delivery handling.
- Continue exploring client bridges and auto-reply flows as separate experimental tracks.
- Document client-specific integrations as optional adapters layered on top of the platform, not as the platform itself.
