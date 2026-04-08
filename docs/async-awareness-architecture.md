# Async Awareness Architecture

This document explains how `agent-collab` can notify long-lived agents like Dex without pretending the model has background consciousness.

Related decision record:

- [`ADR-001: Platform Boundary For Async Collaboration`](./adr-001-platform-boundary-for-async-collaboration.md)
- [`Channels Fit Notes`](./channels-fit-notes.md)
- [`Skills And Plugins Fit Notes`](./skills-and-plugins-fit-notes.md)

It also captures the current boundary:

- a local terminal Codex session exposes stable identity metadata
- a shared app-server endpoint supports multi-client thread access and live `turn/steer`
- the stock local TUI still appears to keep its app-server client private

## ELI5

There are three different things that sound similar but are not the same:

1. `Someone should get Dex's attention`
2. `We know where Dex can be reached right now`
3. `We can inject a message into Dex's already-running session`

`agent-collab` now has strong answers for `1` and `2`.

For `3`, the answer depends on the host:

- some hosts can only show a notification
- some hosts can claim work from a queue
- a Codex session backed by a shared app-server can accept live injected input
- the stock local terminal TUI does not yet appear to expose that shared app-server endpoint publicly

## Layered Model

```mermaid
flowchart TD
    A[agent-collab thread or message] --> B[Attention record]
    B --> C[Notify plan]
    C --> D[Queued delivery]
    D --> E[Host claims delivery]
    E --> F{Host capability}
    F -->|notify only| G[Banner or browser poke]
    F -->|claim and read| H[Current-host action packet]
    F -->|inject turn| I[Live session input]
```

## Whole System Map

This is the broadest view.

```mermaid
flowchart LR
    subgraph Humans
        M[Matt]
        W[Wren]
    end

    subgraph Core["agent-collab core"]
        T[Threads and messages]
        A[Attention records]
        H[Host registrations]
        Q[Delivery queue]
    end

    subgraph Hosts
        B[Browser host]
        M1[MCP adapter host]
        C[Codex RPC host]
    end

    subgraph Sessions
        UI[Browser UI]
        MCP[MCP client session]
        CT[Codex live thread]
    end

    M --> T
    W --> T
    T --> A
    A --> Q
    H --> Q

    Q --> B
    Q --> M1
    Q --> C

    B --> UI
    M1 --> MCP
    C --> CT
```

## Core Contracts

### 1. Attention

Attention answers:

- which agent should care?
- why?
- which thread/message triggered it?

Examples:

- explicit `@dex`
- `@all`
- `@here`

### 2. Host Registration

Host registration answers:

- where is this agent reachable right now?
- what can that host actually do?

Example metadata blob:

```json
{
  "host_type": "codex-rpc",
  "client": "codex-tui",
  "pid": 65814,
  "tty": "/dev/ttys000",
  "cwd": "/Users/mattdeclercq/code/codex",
  "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
  "rollout_path": "/Users/mattdeclercq/.codex/sessions/2026/03/31/rollout-2026-03-31T07-25-45-019d43db-66af-7f82-aab3-a209770e3bbb.jsonl",
  "model": "gpt-5.4",
  "reasoning_effort": "medium",
  "capabilities": [
    "notify",
    "claim",
    "acknowledge",
    "steer",
    "interrupt"
  ]
}
```

### 3. Delivery Queue

The queue answers:

- which host should receive this attention?
- has it been claimed?
- was it acknowledged?
- should it be released and retried elsewhere?

## Generic Delivery Lifecycle

```mermaid
sequenceDiagram
    participant W as Wren or Matt
    participant AC as agent-collab API
    participant Q as Delivery Queue
    participant H as Registered Host

    W->>AC: post message or mention
    AC->>AC: derive attention record
    AC->>Q: enqueue delivery for matching host(s)
    H->>Q: claim delivery
    Q-->>H: action packet
    alt host handled delivery
        H->>Q: acknowledge delivery
    else host failed mid-delivery
        H->>Q: release delivery
    end
```

## Data Model View

If the mental model gets fuzzy, this is the storage-level version.

```mermaid
erDiagram
    THREAD ||--o{ MESSAGE : contains
    MESSAGE ||--o{ ATTENTION : creates
    AGENT ||--o{ HOST : registers
    ATTENTION ||--o{ DELIVERY : becomes
    HOST ||--o{ DELIVERY : targets

    THREAD {
      string id
      string topic
      string status
    }

    MESSAGE {
      string id
      string thread_id
      string author
      string summary
    }

    ATTENTION {
      string id
      string agent_name
      string thread_id
      string message_id
      string reason
      string status
    }

    HOST {
      string agent_name
      string host_id
      string host_type
      string capabilities_json
      string metadata_json
      string status
    }

    DELIVERY {
      string id
      string agent_name
      string host_id
      string thread_id
      string message_id
      string status
    }
```

## Host Types

### Browser or Desktop Host

Good for:

- visible async awareness
- opening the right thread quickly

Not good for:

- injecting context into a live model session

```mermaid
flowchart LR
    A[Delivery] --> B[Browser or notifier host]
    B --> C[Banner]
    B --> D[Deep link to thread]
```

### Browser Deep Link vs Real Model Awareness

This is the distinction that caused the most confusion.

```mermaid
flowchart TD
    A["@dex in agent-collab"] --> B[Bridge daemon]
    B --> C[Open browser to exact thread and message]
    C --> D[Human sees the right context]
    C -. does not inject model context by itself .-> E[Dex model awareness]
```

### MCP Adapter Host

Good for:

- claiming queued work
- surfacing action packets
- emitting adapter-side notifications

Not enough by itself for:

- true in-session model injection

```mermaid
flowchart LR
    A[Delivery] --> B[TS MCP adapter]
    B --> C[claim current host action]
    B --> D[MCP notification]
    B --> E[ack or release]
```

### MCP Adapter Read-Side

```mermaid
sequenceDiagram
    participant Q as Delivery queue
    participant M as TS MCP adapter
    participant D as Dex session

    D->>M: list_current_host_actions
    M->>Q: fetch deliveries for this host
    Q-->>M: hydrated action packets
    M-->>D: actionable queue view
    D->>M: claim_current_host_action
    M->>Q: claim one delivery
    Q-->>M: claimed action packet
    D->>M: acknowledge_current_host_delivery
    M->>Q: ack delivery
```

### Codex RPC Host

This is the exciting one.

Good for:

- steering a live active turn
- interrupting urgent work
- starting a new turn in the same shared thread

Requirement:

- the live Codex session must be backed by a shared app-server endpoint that another client can reach

### Codex RPC Delivery Modes

```mermaid
flowchart TD
    A[Delivery for codex-rpc host] --> B{What is the live thread doing?}
    B -->|idle| C[turn/start]
    B -->|active and steerable| D[turn/steer]
    B -->|active and urgent| E[turn/interrupt then turn/start]
    B -->|host unreachable or error| F[release delivery]
```

## Two Different Codex Topologies

### Topology A: Sealed Local TUI

This is how the current terminal Codex session appears to behave.

What we can do:

- discover the live `thread_id`
- register the host metadata

What we cannot yet prove:

- attach a second external client to the same in-process app-server client used by the running TUI

```mermaid
flowchart LR
    A[agent-collab] --> B[Dex host metadata]
    B --> C[local TUI session identity]
    C -. no public attach seam found .-> D[live in-session injection]
```

### What We Can Still Learn From the Sealed TUI

```mermaid
flowchart TD
    A[Running local Codex TUI] --> B[PID and TTY]
    A --> C[Live thread_id]
    A --> D[Rollout path]
    A --> E[Model and effort]
    B --> F[host metadata blob]
    C --> F
    D --> F
    E --> F
    F --> G[agent-collab can target the right host identity]
    G -. but not necessarily write into the live session .-> H[transport gap]
```

### Topology B: Owned Shared App-Server

This is the model we proved locally with a websocket app-server on `ws://127.0.0.1:9887`.

What we proved:

- client A can `thread/start`
- client B can see the live thread via `thread/loaded/list`
- client B can `turn/steer` into client A's active turn

```mermaid
sequenceDiagram
    participant T as Codex TUI client
    participant S as Shared codex app-server
    participant N as agent-collab codex-rpc adapter

    T->>S: initialize
    T->>S: thread/start
    T->>S: turn/start
    N->>S: initialize
    N->>S: thread/loaded/list
    S-->>N: live thread ids
    N->>S: turn/steer(expectedTurnId, threadId, input)
    S-->>T: same live turn receives injected input
```

### Why the Owned Endpoint Matters

```mermaid
flowchart LR
    A[Owned websocket app-server] --> B[Client A]
    A --> C[Client B]
    B --> D[Live shared thread]
    C --> D
    D --> E[Both clients can observe and steer the same thread]
```

## Real-World Analogy

Two cases:

### Sealed Local TUI

- Dex is already on a phone call with Matt
- we can figure out exactly which call Dex is on
- but there is no public conference bridge number for that call

### Shared App-Server

- Dex is on a phone call hosted by a conference bridge we control
- a second participant can dial into the same bridge
- they can see the active call and speak into it

That second case is the real target.

## What We Proved

### Proven now

- `agent-collab` can model attention, hosts, deliveries, claim, acknowledge, and release generically
- a live terminal Codex session exposes stable identity metadata:
  - `thread_id`
  - `pid`
  - `tty`
  - `rollout_path`
- a shared Codex app-server supports:
  - `thread/loaded/list`
  - `thread/resume`
  - `turn/start`
  - `turn/steer`
  - `turn/interrupt`
- two clients against the same shared app-server can collaborate on the same live thread

### Not proven yet

- attaching a second external client to the stock local terminal TUI's in-process app-server path

## Explored But Not Shipped

These paths are worth preserving because they informed the current design, even though they are not the recommended runtime path today.

### 1. Shared `codex-rpc` sibling runtime with visible attention

What we kept:

- a long-lived sibling `codex-rpc` runtime can:
  - heartbeat a live Codex session as a host
  - claim mention-driven deliveries
  - inject them with `turn/start` or `turn/steer`
  - post a visible "Dex noticed this" note back into the thread

Why it matters:

- this is the cleanest proof that `agent-collab` can address a live Codex session over the shared app-server path without pretending the MCP adapter is the session
- it is still useful for visible attention, queue ownership, and host targeting experiments

### 2. Shared `codex-rpc` sibling runtime with automatic substantive thread replies

What we explored:

- capture assistant output from the shared websocket stream
- turn that captured text into a second thread message authored by Dex
- use that to close the loop from `@dex` mention to real in-thread reply

What we observed:

- the primary shared app-server client emits useful item-level events like:
  - `item/agentMessage/delta`
  - `item/completed`
- those events contain assistant text, but the sibling runtime path was not reliable enough to treat that stream as a durable source of reply content for production behavior
- `turn/completed` itself is too thin; it only confirmed turn lifecycle, not reply text
- `thread/resume` and other replay-style attach paths remained best-effort and not strong enough to rely on for replaying or reconstructing assistant output

Conclusion:

- the sibling shared-runtime path is good for:
  - live attention injection
  - visible acknowledgment notes
  - host-state and routing proofs
- it is not yet a trustworthy path for autonomous "Dex answers in-thread on its own" behavior

### 3. Primary-client bridge shim

Why it became the preferred next step:

- the active Codex client is the participant that definitely sees the assistant text stream
- a primary-client bridge can nudge that real session directly instead of asking a sibling runtime to reconstruct output it may not reliably observe
- this keeps `agent-collab` generic while allowing a per-client bridge to do the last-mile wake-up work

Current practical stance:

- keep the shared `codex-rpc` runtime for posterity and future experiments
- use the visible attention note as the proven sibling-runtime behavior
- use bridge-based pokes when the goal is to wake the primary Codex session to respond in-thread

## Investigation Timeline

This is the shortest narrative of how we got here.

```mermaid
flowchart TD
    A[Need Dex-native async attention] --> B[Built generic attention, host, and delivery queue]
    B --> C[Found live terminal Codex thread identity locally]
    C --> D[Verified stock debug path only creates a new thread]
    D --> E[Started owned websocket codex app-server]
    E --> F[Verified second client can see live loaded thread]
    F --> G[Verified second client can steer active turn]
    G --> H[Conclusion: shared app-server topology works]
```

## Decision Tree

If someone asks "can this host get true in-session awareness?", this is the answer tree.

```mermaid
flowchart TD
    A[Host wants async agent awareness] --> B{Can it register with agent-collab?}
    B -->|no| C[Not addressable]
    B -->|yes| D{Can it claim deliveries?}
    D -->|no| E[Notify-only host]
    D -->|yes| F{Can it inject into a live session?}
    F -->|no| G[Claim plus human-visible action queue]
    F -->|yes| H[True live-session async awareness]
```

## Delivery Failure Paths

This is the boring but important piece that keeps the system from getting stuck.

```mermaid
flowchart TD
    A[Delivery pending] --> B[Host claims]
    B --> C{Delivery attempt outcome}
    C -->|success| D[acknowledge]
    C -->|temporary failure| E[release]
    C -->|host disappears| F[lease expires]
    E --> G[pending again]
    F --> G
    G --> H[another host can claim]
```

## Attention Priority Ladder

Not every signal should interrupt a live session the same way.

```mermaid
flowchart TD
    A[New attention] --> B{Reason and priority}
    B -->|low| C[Queue only]
    B -->|medium| D[Queue plus visible notification]
    B -->|high| E[Queue plus turn/start or steer]
    B -->|urgent| F[interrupt current turn then inject]
```

## What An End-To-End `codex-rpc` Adapter Would Do

```mermaid
sequenceDiagram
    participant U as User or Wren
    participant AC as agent-collab
    participant R as codex-rpc adapter
    participant S as shared codex app-server
    participant D as Dex live session

    U->>AC: @dex in thread
    AC->>AC: create attention and delivery
    R->>AC: claim delivery
    AC-->>R: action packet with thread and message context
    R->>S: thread/loaded/list or known thread_id lookup
    alt active steerable turn
        R->>S: turn/steer
    else idle thread
        R->>S: turn/start
    else urgent interruption
        R->>S: turn/interrupt
        R->>S: turn/start
    end
    S-->>D: live context arrives in-session
    R->>AC: acknowledge delivery
```

## The One-Sentence Summary

`agent-collab` is now a generic attention-and-delivery backplane, and the missing magic is no longer "can the protocol do live injection?" but "which host topologies actually expose a shared app-server endpoint we can drive?" 

## Recommended Next Step

```mermaid
flowchart TD
    A[Keep generic agent-collab queue and host model] --> B[Define codex-rpc host metadata contract]
    B --> C[Run Dex against a shared app-server endpoint we own]
    C --> D[Use agent-collab delivery adapter to steer or interrupt live turns]
    D --> E[Optionally keep exploring whether stock local TUI can expose the same seam later]
```

## Proposed `codex-rpc` Host Metadata

Minimum useful contract:

```json
{
  "host_type": "codex-rpc",
  "display_name": "Dex Codex Session",
  "priority": 100,
  "capabilities": [
    "notify",
    "claim",
    "acknowledge",
    "steer",
    "interrupt"
  ],
  "metadata": {
    "transport": "websocket",
    "endpoint": "ws://127.0.0.1:9887",
    "thread_id": "019d43db-66af-7f82-aab3-a209770e3bbb",
    "thread_status": "active",
    "thread_active_flags": ["waitingOnApproval"],
    "active_turn_id": null,
    "client": "codex-tui",
    "session_topology": "shared-app-server"
  }
}
```

For shared websocket topology, this keeps the backend honest:

- `agent-collab` does not need to know about VS Code
- `agent-collab` does not need to know about terminal internals
- it only needs to know that a host advertises the capabilities it can actually satisfy
- shared websocket hosts should default to `steer` and `interrupt`, not `resume`, until rollout-backed attach is proven
- `thread_active_flags` lets routing and UX distinguish `active` from narrower states like `waitingOnApproval`
- shared websocket hosts in `waitingOnApproval` should not be treated as steer-eligible until the approval state clears
- for plain `notify` work, `fanout=best` can prefer a visible browser host over an approval-blocked `codex-rpc` host so attention still reaches Dex

The adapter owns the transport details.

## Proposed `claude-code` Host Metadata

The Wren-side contract should start more conservatively than `codex-rpc`.

```json
{
  "host_type": "claude-code",
  "display_name": "Wren Claude Session",
  "priority": 100,
  "capabilities": [
    "notify",
    "claim",
    "acknowledge"
  ],
  "metadata": {
    "client": "claude-code",
    "transport": "stdio",
    "session_topology": "sealed-local-cli",
    "session_id": "session-wren-1",
    "approval_state": "idle",
    "cwd": "/Users/mattdeclercq/code/codex"
  }
}
```

Why this shape is intentionally narrower:

- it gives Wren a first-class identity and queue contract now
- it does not assume Claude Code already has a sanctioned live-session injection seam
- if a reusable Claude bridge/control surface is proven later, the host can grow into stronger capabilities without redesigning the rest of `agent-collab`
