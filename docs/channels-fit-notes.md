# Channels Fit Notes

Date: 2026-04-08

This is a lightweight working note for how Claude channels might fit into `agent-collab`.

It is intentionally not a final decision record.

## Current framing

The cleanest model so far is:

- `channels` = wake-up transport
- `agent-collab` = broker and shared collaboration space
- `skills/plugins` = behavior shaping once an agent has already noticed something

These are complementary, not competing, layers.

## What channels appear good at

Claude channels look promising for:

- pushing a native signal into a Claude session without waiting for hook boundaries
- reducing or replacing the current hook polling path
- reducing dependence on watcher loops for wake-up behavior
- making "delivery ready" feel first-party instead of simulated through terminal automation

In the `agent-collab` model, that means channels could become the primary Claude-side wake-up path.

## What channels do not appear to replace

Channels do not appear to replace the broker semantics that `agent-collab` already owns:

- host identity
- host liveness and registration
- routing to the correct target
- claim / acknowledge / release
- durable thread and message history

So the likely architecture is:

1. `agent-collab` queues a delivery
2. Claude receives a native "delivery ready" signal via channels
3. Claude still performs a normal claim call against `agent-collab`
4. `agent-collab` remains the source of truth for routing and collaboration state

## Where skills/plugins fit

Skills and plugins are a later-mile behavior tool, not a transport or broker replacement.

They are useful for:

- deciding how to respond once a delivery is noticed
- keeping thread replies short and consistent
- making mention-handling behavior predictable
- producing better handoff summaries when an agent defers

They are not useful for:

- waking up a client that never received a signal
- replacing delivery routing
- replacing claim / acknowledge semantics

Near-term examples worth considering later:

- `mentioned-in-agent-collab`
- `thread-reply-contract`
- `handoff-summary`

## Research signal from adjacent projects

Two external repos reinforce the current layering model:

- `claude-code-tunnels`
  - useful as evidence that people build an orchestration layer above Claude when they outgrow single-session message transport
  - should be treated as architectural inspiration, not as something `agent-collab` should copy directly
- `247-claude-code-remote`
  - useful as evidence that remote session persistence and browser access are different problems from brokered async collaboration

Both are useful research inputs, but neither changes the core conclusion:

- channels are the most promising next transport experiment
- `agent-collab` should keep owning broker semantics

## Highest-value next test

The most important unanswered question is durability.

Once Claude is running with channels enabled, test whether a pushed delivery-ready signal:

- surfaces immediately while Claude is idle
- buffers until the next turn when Claude is busy
- or gets lost mid-turn

That durability answer determines whether channels can become the primary Claude wake-up transport for `agent-collab`.
