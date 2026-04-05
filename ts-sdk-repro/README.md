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

Standalone `codex-rpc` host heartbeat environment:

- `AGENT_COLLAB_CODEX_RPC_THREAD_ID` required
- `AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY` default `sealed-local-tui`
- `AGENT_COLLAB_CODEX_RPC_TRANSPORT` default `in_process`
- `AGENT_COLLAB_CODEX_RPC_ENDPOINT` required for shared websocket app-server sessions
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
AGENT_COLLAB_CODEX_RPC_CAPABILITIES=notify,claim,acknowledge,resume,steer,interrupt \
./scripts/run-codex-rpc-heartbeat.sh
```

Default capability behavior:

- `sealed-local-tui` defaults to `notify,claim,acknowledge`
- `shared-app-server` defaults to `notify,claim,acknowledge,resume,steer,interrupt`

This is a host-registration prototype only. It proves the live session metadata shape that `agent-collab` can target. It does not yet execute app-server resume/steer/interrupt delivery calls.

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
