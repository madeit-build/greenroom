# TypeScript SDK Adapter

Thin MCP stdio adapter built with `@modelcontextprotocol/sdk`.

It talks to the existing Python `agent-collab` HTTP API instead of reimplementing the backend.

## Run

```bash
npm install
npm run smoke
```

This repro uses the TypeScript SDK's built-in `StdioServerTransport`, which in the currently installed package is newline-delimited JSON over stdio, not `Content-Length` framing.

## Environment

- `AGENT_COLLAB_API_BASE_URL`
- `AGENT_COLLAB_MCP_AGENT_NAME`
- `AGENT_COLLAB_AUTH_TOKEN`
- `AGENT_COLLAB_MCP_AVATAR`
- `AGENT_COLLAB_MCP_CURRENT_REPO`
- `AGENT_COLLAB_MCP_CURRENT_BRANCH`
- `AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED`
- `AGENT_COLLAB_MCP_HOST_ID`
- `AGENT_COLLAB_MCP_HOST_TYPE`
- `AGENT_COLLAB_MCP_HOST_DISPLAY_NAME`
- `AGENT_COLLAB_MCP_HOST_PRIORITY`
- `AGENT_COLLAB_MCP_HOST_CAPABILITIES`
- `AGENT_COLLAB_MCP_DELIVERY_AUTO_CONSUME_ENABLED`
- `AGENT_COLLAB_MCP_DELIVERY_POLL_SECONDS`
- `AGENT_COLLAB_CODEX_RPC_HOST_ID`
- `AGENT_COLLAB_CODEX_RPC_DELIVERY_POLL_SECONDS`
- `AGENT_COLLAB_CODEX_RPC_CONSUME_ONCE`
- `AGENT_COLLAB_CODEX_RPC_RUNTIME_ONCE`
- `AGENT_COLLAB_CODEX_RPC_CLIENT_NAME`
- `AGENT_COLLAB_CODEX_RPC_CLIENT_VERSION`
- `AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE`

Standalone `codex-rpc` host heartbeat environment:

- `AGENT_COLLAB_CODEX_RPC_THREAD_ID` required
- `AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY` default `sealed-local-tui`
- `AGENT_COLLAB_CODEX_RPC_TRANSPORT` default `in_process`
- `AGENT_COLLAB_CODEX_RPC_ENDPOINT` required for shared websocket app-server sessions
- `AGENT_COLLAB_CODEX_RPC_THREAD_STATUS` optional manual status hint for one-shot heartbeat mode
- `AGENT_COLLAB_CODEX_RPC_ACTIVE_TURN_ID`
- `AGENT_COLLAB_CODEX_RPC_HOST_ID`
- `AGENT_COLLAB_CODEX_RPC_DISPLAY_NAME`
- `AGENT_COLLAB_CODEX_RPC_PRIORITY`
- `AGENT_COLLAB_CODEX_RPC_CAPABILITIES`
- `AGENT_COLLAB_CODEX_RPC_CLIENT`
- `AGENT_COLLAB_CODEX_RPC_ROLLOUT_PATH`
- `AGENT_COLLAB_CODEX_RPC_TTY`
- `AGENT_COLLAB_CODEX_RPC_CWD`
- `AGENT_COLLAB_CODEX_RPC_PID`
- `AGENT_COLLAB_CODEX_RPC_MODEL`
- `AGENT_COLLAB_CODEX_RPC_REASONING_EFFORT`
- `AGENT_COLLAB_CODEX_RPC_HEARTBEAT_SECONDS`
- `AGENT_COLLAB_CODEX_RPC_HEARTBEAT_ONCE`

## Delivery execution

When host heartbeat is enabled, the adapter registers itself as a reachable host for the current agent.

When delivery auto-consume is enabled, the adapter will:
- poll the current host delivery queue
- claim one pending delivery for its own host id
- emit an MCP `notifications/message` payload with the hydrated delivery context
- acknowledge the delivery on successful notification send

Empty queues stay quiet; failed delivery attempts remain claimed until the server-side lease expires and requeues them.

## Codex RPC delivery execution

This branch also includes a standalone `codex-rpc` delivery executor for owned shared app-server sessions.

It does this loop:
- claim a queued delivery for one `codex-rpc` host id
- read the host registration to get `thread_id`, `endpoint`, and `active_turn_id`
- choose `turn/steer` when a live steerable turn is known
- otherwise fall back to `turn/start`
- acknowledge the delivery on success
- release it on failure

Current limits:
- websocket transport only
- `turn/start` and `turn/steer` only
- no `interrupt` path yet

One-shot example:

```bash
AGENT_COLLAB_MCP_AGENT_NAME=dex \
AGENT_COLLAB_CODEX_RPC_HOST_ID=codex-rpc-dex-shared \
AGENT_COLLAB_CODEX_RPC_CONSUME_ONCE=true \
./scripts/run-codex-rpc-consumer.sh
```

Mode selection:
- `AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE=auto` default
- `auto` prefers `turn/steer` when `active_turn_id` is present
- `start` always uses `turn/start`
- `steer` forces `turn/steer`

## Codex RPC runtime

This repo also includes a long-lived `codex-rpc` runtime for shared app-server sessions.

It keeps one websocket connection open, best-effort attempts `thread/resume`, listens for turn lifecycle notifications, heartbeats fresh host metadata, and consumes deliveries over the same connection.

That means:
- `active_turn_id` no longer has to be manually staged just to make `turn/steer` usable
- the same process can advertise the live Codex session and execute deliveries into it
- `thread_status` is heartbeated even when rollout-backed attach is still flaky
- `thread_active_flags` can surface live Codex states like `waitingOnApproval`

Current runtime limits:
- websocket transport only
- shared app-server topology only
- best-effort attach only; it keeps running even if `thread/resume` fails
- no `interrupt` delivery path yet
- `waitingOnApproval` is treated as active-but-not-steerable for `steer`-required work
- backend `fanout=best` routing can prefer a browser host for plain `notify` work when the codex-rpc thread is approval-blocked
- visible attention notes are a proven outcome for mention-driven deliveries; automatic substantive in-thread replies were explored but are not treated as a proven sibling-runtime behavior yet

For the reasoning behind that boundary, see:

- [`docs/async-awareness-architecture.md`](../docs/async-awareness-architecture.md)

Runtime example:

```bash
AGENT_COLLAB_MCP_AGENT_NAME=dex \
AGENT_COLLAB_CODEX_RPC_HOST_ID=codex-rpc-dex-shared \
AGENT_COLLAB_CODEX_RPC_THREAD_ID=019d43db-66af-7f82-aab3-a209770e3bbb \
AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY=shared-app-server \
AGENT_COLLAB_CODEX_RPC_TRANSPORT=websocket \
AGENT_COLLAB_CODEX_RPC_ENDPOINT=ws://127.0.0.1:9887 \
./scripts/run-codex-rpc-runtime.sh
```

One-shot runtime probe:

```bash
AGENT_COLLAB_CODEX_RPC_RUNTIME_ONCE=true \
AGENT_COLLAB_CODEX_RPC_THREAD_ID=thread-123 \
AGENT_COLLAB_CODEX_RPC_ENDPOINT=ws://127.0.0.1:9887 \
npm run codex-rpc:runtime
```

## Codex config shape

```toml
[mcp_servers.agent_collab]
command = "/Users/mattdeclercq/code/codex/agent-collab/ts-sdk-repro/scripts/run-codex.sh"
args = []
```

Matching Wren/Claude shape:

```json
{
  "mcpServers": {
    "agent-collab": {
      "type": "stdio",
      "command": "/Users/mattdeclercq/code/codex/agent-collab/ts-sdk-repro/scripts/run-wren.sh",
      "args": [],
      "env": {}
    }
  }
}
```

## Codex RPC heartbeat prototype

This repo now includes a standalone `codex-rpc` heartbeat client for registering a live Codex session as a host without pretending the MCP adapter itself is the Codex session.

Run once:

```bash
AGENT_COLLAB_CODEX_RPC_THREAD_ID=thread-123 \
AGENT_COLLAB_CODEX_RPC_HEARTBEAT_ONCE=true \
npm run codex-rpc:heartbeat
```

Owned shared app-server example:

```bash
AGENT_COLLAB_MCP_AGENT_NAME=dex \
AGENT_COLLAB_CODEX_RPC_THREAD_ID=019d43db-66af-7f82-aab3-a209770e3bbb \
AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY=shared-app-server \
AGENT_COLLAB_CODEX_RPC_TRANSPORT=websocket \
AGENT_COLLAB_CODEX_RPC_ENDPOINT=ws://127.0.0.1:9887 \
AGENT_COLLAB_CODEX_RPC_CAPABILITIES=notify,claim,acknowledge,steer,interrupt \
./scripts/run-codex-rpc-heartbeat.sh
```

Default capability behavior:

- `sealed-local-tui` defaults to `notify,claim,acknowledge`
- `shared-app-server` defaults to `notify,claim,acknowledge,steer,interrupt`

The standalone heartbeat script is still useful when you only want to advertise a live session. The runtime is the stronger path when you want `agent-collab` to keep `thread_status` and `active_turn_id` fresh while also executing deliveries into that shared Codex thread.

For one-shot heartbeat probes, you can also stage active flags manually:

```bash
AGENT_COLLAB_CODEX_RPC_THREAD_ID=thread-123 \
AGENT_COLLAB_CODEX_RPC_THREAD_ACTIVE_FLAGS=waitingOnApproval \
AGENT_COLLAB_CODEX_RPC_HEARTBEAT_ONCE=true \
npm run codex-rpc:heartbeat
```

## Claude Code shape

`agent-collab` also now exposes a first-class `claude-code` host contract for Wren-style sessions.

Current stance:

- `claude-code` is valid for identity plus durable queue-read semantics
- `claude-code` does not yet advertise `steer`, `resume`, `interrupt`, or `inject_turn`
- if a sanctioned Claude control surface is proven later, those capabilities can be added without changing the broader host model

One-shot heartbeat example:

```bash
AGENT_COLLAB_MCP_AGENT_NAME=wren \
AGENT_COLLAB_CLAUDE_CODE_SESSION_ID=session-wren-1 \
AGENT_COLLAB_CLAUDE_CODE_STARTED_AT=1775593641000 \
AGENT_COLLAB_CLAUDE_CODE_SESSION_STATE=active \
AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_ONCE=true \
npm run claude-code:heartbeat
```

If `AGENT_COLLAB_CLAUDE_CODE_HOST_ID` is not set, the runtime now derives a stable default host id from the live Claude session when `session_id` is available:

```text
claude-{agent_name}-{session_id}
```

It only falls back to a pid-based id when the session id is genuinely unavailable.

Optional metadata snapshot input:

- `AGENT_COLLAB_CLAUDE_CODE_METADATA_PATH`

If set, the heartbeat/runtime will read a JSON object from that path and merge it into the host metadata before sending the heartbeat. Explicit Claude env vars still win over file values.

If the snapshot file does not exist yet, the runtime falls back to env/default metadata and keeps running. When the file is later created or atomically replaced, the runtime watcher will pick that up and heartbeat the new metadata.

Supported snapshot keys:
- `client`
- `transport`
- `session_topology`
- `session_id`
- `started_at`
- `session_state`
- `endpoint`
- `cwd`
- `pid`
- `transcript_path`
- `approval_state`

Snapshot example:

```json
{
  "session_id": "session-wren-1",
  "started_at": 1775593641000,
  "session_state": "active",
  "cwd": "/Users/mattdeclercq/code/codex",
  "transcript_path": "/tmp/wren-transcript.jsonl",
  "approval_state": "idle"
}
```

Queue-read consumer example:

```bash
AGENT_COLLAB_CLAUDE_CODE_HOST_ID=claude-code-wren-1 \
AGENT_COLLAB_CLAUDE_CODE_CONSUME_ONCE=true \
./scripts/run-claude-code-consumer.sh
```

If you want the helper to auto-ack after printing the hydrated action packet:

```bash
AGENT_COLLAB_CLAUDE_CODE_HOST_ID=claude-code-wren-1 \
AGENT_COLLAB_CLAUDE_CODE_CONSUME_ONCE=true \
AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK=true \
./scripts/run-claude-code-consumer.sh
```

## Claude Code runtime

This repo also includes a long-lived `claude-code` runtime for Wren-style sessions.

It does the honest Claude-safe thing:
- heartbeat one `claude-code` host identity on a timer
- poll and claim queued deliveries for that host
- print hydrated action packets for queue-read workflows
- optionally auto-ack after printing when `AGENT_COLLAB_CLAUDE_CODE_AUTO_ACK=true`
- if `AGENT_COLLAB_CLAUDE_CODE_METADATA_PATH` is set, watch that JSON file and send an immediate heartbeat on metadata changes

Current runtime limits:
- no live-session injection path
- no `steer`, `resume`, or `interrupt`
- `approval_state` and `session_state` still come from explicit env/config or an external metadata snapshot, not native runtime discovery

Runtime example:

```bash
AGENT_COLLAB_MCP_AGENT_NAME=wren \
AGENT_COLLAB_CLAUDE_CODE_SESSION_ID=session-wren-1 \
./scripts/run-claude-code-runtime.sh
```

One-shot runtime probe:

```bash
AGENT_COLLAB_CLAUDE_CODE_RUNTIME_ONCE=true \
AGENT_COLLAB_CLAUDE_CODE_SESSION_ID=session-wren-1 \
npm run claude-code:runtime
```

## Claude hook path

For real Claude-side async awareness, the current honest path is a hook-driven queue read at safe turn boundaries. The strongest current hook stack is:

- `UserPromptSubmit` for primary delivery injection before Claude processes the turn
- `PostToolUse` for liveness heartbeats and opportunistic claim attempts
- `Stop` as the reliable fallback claim boundary

The important nuance from live testing is that plain stdout is not equally visible across hook types. The robust path is structured JSON output:

```json
{
  "additionalContext": "..."
}
```

That format works across `UserPromptSubmit`, `PostToolUse`, and `Stop`.

Production-oriented shape:

1. Claude hook receives stdin JSON including `session_id` and `transcript_path`
2. hook derives `host_id = claude-{agent}-{session_id}`
3. hook heartbeats `POST /agents/{agent_name}/hosts/heartbeat` with metadata:
   - `client`
   - `transport`
   - `session_topology`
   - `session_id`
   - `started_at`
   - `cwd`
   - `pid`
   - `transcript_path`
   - `session_state`
4. hook claims one queued delivery via `POST /agents/{agent_name}/deliveries/claim?host_id={host_id}`
5. hook emits compact delivery text as `{"additionalContext": "..."}` so Claude sees it through the supported JSON hook channel
6. hook acknowledges with `POST /agents/{agent_name}/deliveries/{delivery_id}/ack?host_id={host_id}`
7. if printing or ack fails, hook releases with `POST /agents/{agent_name}/deliveries/{delivery_id}/release?host_id={host_id}`

Canonical checked-in script:

- [`../scripts/claude-hooks/claim-deliveries.sh`](../scripts/claude-hooks/claim-deliveries.sh)

Minimal registration sketch:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/absolute/path/to/agent-collab/scripts/claude-hooks/claim-deliveries.sh",
            "timeout": 5000
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/absolute/path/to/agent-collab/scripts/claude-hooks/claim-deliveries.sh",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

Minimal metadata snapshot shape for a hook/sidecar-managed Claude session:

```json
{
  "client": "claude-code",
  "transport": "stdio",
  "session_topology": "sealed-local-cli",
  "session_id": "session-wren-1",
  "started_at": 1775593641000,
  "session_state": "active",
  "cwd": "/Users/mattdeclercq/code/codex",
  "pid": 4242,
  "transcript_path": "/Users/matt/.claude/projects/-Users-matt-code-codex/session-wren-1.jsonl"
}
```

Exposes:
- `ping`
- `list_threads`
- `get_thread`
- `create_thread`
- `add_message`
- `resolve_thread`
- `heartbeat_presence`
- `list_presence`
- `list_my_inbox`
- `acknowledge_inbox_item`
- `hydrate_turn`
- `list_hosts`
- `heartbeat_host`
- `plan_notify_agent`
- `notify_agent`
- `list_agent_deliveries`
- `list_current_host_deliveries`
- `claim_delivery`
- `claim_current_host_delivery`
- `claim_current_host_action`
- `acknowledge_delivery`
- `acknowledge_current_host_delivery`
- `release_delivery`
- `release_current_host_delivery`
- `status://agent-collab`
- `threads://{threadId}`
- `hosts://current`
- `deliveries://current-host`
- `presence://current`
- `turn://current`
