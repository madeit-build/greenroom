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
- `AGENT_COLLAB_CODEX_RPC_CLIENT_NAME`
- `AGENT_COLLAB_CODEX_RPC_CLIENT_VERSION`
- `AGENT_COLLAB_CODEX_RPC_DELIVERY_MODE`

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
