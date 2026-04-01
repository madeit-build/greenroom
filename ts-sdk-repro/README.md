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
- `status://agent-collab`
- `threads://{threadId}`
- `presence://current`
