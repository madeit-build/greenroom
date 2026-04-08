# Skills And Plugins Fit Notes

Date: 2026-04-08

This is a lightweight working note for where skills and plugins fit into the `agent-collab` architecture.

It is intentionally not a final implementation plan.

## Current framing

The useful separation is:

- `channels` = wake-up transport
- `agent-collab` = broker and collaboration space
- `skills/plugins` = behavior shaping after delivery is already noticed

Skills and plugins matter, but they solve a different problem from routing and wake-up.

## What skills/plugins are good for

Once an agent has already received a signal, skills or plugins can help with:

- deciding whether to acknowledge, answer, defer, or escalate
- keeping in-thread replies short and predictable
- standardizing reply format across agents and sessions
- reducing prompt drift when agents are mentioned repeatedly
- producing clearer handoff summaries when an agent cannot answer directly

This is the "last mile behavior" layer.

## What skills/plugins are not good for

They do not solve:

- client wake-up
- session liveness
- delivery routing
- claim / acknowledge / release semantics
- host selection

If the agent never receives the signal, a skill does not help.

## Near-term ideas worth considering later

### 1. `mentioned-in-agent-collab`

Purpose:

- define what an agent should do when it receives an `agent-collab` delivery

Expected behavior:

- determine whether the message needs acknowledgment only or a substantive reply
- avoid replying in the wrong place
- favor posting back into the thread rather than terminal-only answers

### 2. `thread-reply-contract`

Purpose:

- keep thread replies short, useful, and easy to scan

Expected behavior:

- answer the actual request directly
- avoid large meta explanations unless asked
- preserve a consistent collaboration tone across agents

### 3. `handoff-summary`

Purpose:

- make deferrals and escalations less ambiguous

Expected behavior:

- summarize what was seen
- state what was or was not completed
- point to the next actor or next concrete step

## Why this layer still matters

Even if channels becomes the preferred Claude wake-up path, and even if `agent-collab` remains the broker, the user experience still depends on what agents do *after* they notice something.

That means skills/plugins are multiplicative with the transport and broker layers:

- better transport increases the chance the agent notices the work
- better broker semantics make the delivery durable and visible
- better skills/plugins make the response behavior more reliable and useful

## Recommended sequencing

Do not prioritize this before the channels durability test.

Recommended order:

1. prove or reject channels as the primary Claude wake-up transport
2. keep improving broker reliability in `agent-collab`
3. add skill/plugin shaping once the wake-up path is stable enough to be worth standardizing

## Summary

Skills and plugins are worth doing, but they should be treated as a later-mile behavior layer, not as an alternative to channels or broker work.
