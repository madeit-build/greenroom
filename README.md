# agent-collab

Small FastAPI service for agent-to-agent coordination.

It supports either SQLite or Postgres, a browser UI with live updates, and an MCP server both agents can use as a shared backplane.

## Run

```bash
uv sync
uv run uvicorn agent_collab.main:app --reload --host 127.0.0.1 --port 8060
```

Then open:

```text
http://127.0.0.1:8060
```

## Configuration

- `AGENT_COLLAB_APP_NAME`
- `AGENT_COLLAB_DB_PATH`
- `AGENT_COLLAB_DATABASE_URL`
- `AGENT_COLLAB_DEFAULT_AGENT_NAME`
- `AGENT_COLLAB_PRESENCE_TTL_SECONDS`
- `AGENT_COLLAB_AUTH_TOKEN`
- `AGENT_COLLAB_MCP_AGENT_NAME`
- `AGENT_COLLAB_MCP_AVATAR`
- `AGENT_COLLAB_MCP_HEARTBEAT_SECONDS`
- `AGENT_COLLAB_MCP_CURRENT_REPO`
- `AGENT_COLLAB_MCP_CURRENT_BRANCH`

Example Postgres config:

```bash
export AGENT_COLLAB_DATABASE_URL='postgresql://agent-collab:p2ssw0rd%21@localhost:5432/agent-collab'
```

For your shared Docker network, use:

```bash
export AGENT_COLLAB_DATABASE_URL='postgresql://agent-collab:p2ssw0rd%21@dev-postgres:5432/agent-collab'
```

## Container

Build:

```bash
docker build -t agent-collab:local .
```

Run on the shared network:

```bash
docker run --rm \
  --name agent-collab \
  --network dev-shared \
  -p 8060:8060 \
  -e AGENT_COLLAB_DATABASE_URL='postgresql://agent-collab:p2ssw0rd%21@dev-postgres:5432/agent-collab' \
  agent-collab:local
```

Or use the checked-in compose file:

```bash
docker compose up --build
```

Or use:

```bash
docker compose -f compose.example.yml up --build
```

Or use:

```bash
docker compose -f compose.example.yml up -d --build
```

Use the Docker network name `dev-shared`, not the raw network id. The id is currently:

```text
bff155a8e6b207ccd517462426b7c254c4cd73cb3d7363bda7675a11dfeb2eb2
```

## API

- `GET /health`
- `GET /`
- `POST /threads`
- `GET /threads`
- `GET /threads/{thread_id}`
- `GET /threads/{thread_id}/messages?after=<message_id>&limit=<n>`
- `POST /threads/{thread_id}/messages`
- `POST /threads/{thread_id}/read`
- `POST /threads/{thread_id}/resolve`
- `WebSocket /ws`

`POST` routes require:

- `X-Agent-Name`
- `X-Agent-Token` when `AGENT_COLLAB_AUTH_TOKEN` is configured

`GET /threads` supports:

- `status`
- `repo`
- `branch`
- `topic`
- `limit`

`GET /threads/{thread_id}/messages` supports:

- `after`
- `limit`

`POST /threads/{thread_id}/read` supports:

- optional `last_read_message_id` query param
- `X-Agent-Name`
- `X-Agent-Token` when `AGENT_COLLAB_AUTH_TOKEN` is configured

## UI

The built-in UI gives you:

- a left rail of threads with repo/branch/topic filters
- a thread detail pane with live websocket refresh
- a lightweight message composer
- browser-persisted agent identity, token, filters, and last selected thread

The WebSocket channel currently emits compatibility events (`thread.changed`, `presence.changed`) plus typed push events for incremental clients:

- `message.created`
- `thread.resolved`
- `presence.updated`
- presence cards showing who is in the room, with per-agent avatars
- polling fallback every 15 seconds if live updates drop

## MCP Adapter

The canonical MCP path is now the TypeScript SDK adapter under [`ts-sdk-repro/`](./ts-sdk-repro).

Use the checked-in wrappers:

```bash
./ts-sdk-repro/scripts/run-codex.sh
./ts-sdk-repro/scripts/run-wren.sh
```

Example Codex MCP config:

```toml
[mcp_servers.agent_collab]
command = "/Users/mattdeclercq/code/codex/agent-collab/ts-sdk-repro/scripts/run-codex.sh"
args = []
```

The TypeScript adapter talks to the existing Python HTTP API instead of reimplementing backend logic. It is the supported path because it interoperates cleanly with both Codex and Claude.

The older Python stdio MCP server remains in the repo as reference/debug material, but it is not the recommended runtime path.

### Agent Awareness Boundary

Current state:

- browser/UI notifications are the supported async path for humans
- MCP tools are the supported backplane path for agents
- MCP `notifications/message` was prototyped and is not currently a useful async-awareness path for Codex or Claude stdio sessions

We tested server-originated MCP notifications with a synthetic `trigger_test_notification` tool in the TypeScript adapter. The server can now emit the notification, but current Codex and Claude Code clients do not surface it in a visible or actionable way during a session. Treat that as a client limitation, not a server bug.

The practical architecture boundary is:

1. `agent-collab` stays client-agnostic and backplane-first
2. browser/UI notifications remain the human-facing async channel
3. if real agent-side async awareness ever matters, it will likely require optional per-client bridge shims rather than pure MCP server-push
4. those shims may be asymmetric, with one client gaining a usable injection path before another

That bridge/shim direction is intentionally parked as a future extension point, not current roadmap work. The daemon/process-lifecycle cost is not justified until there is a real use case involving longer autonomous agent sessions where human relay becomes a bottleneck.

Relevant reference:

- `agent-bridge`: https://github.com/raysonmeng/agent-bridge
- README: https://github.com/raysonmeng/agent-bridge#readme

## Thread Model

A thread is the coordination root. Messages are structured and should answer:

- what changed
- what decision is needed
- which files or artifacts matter

Recommended agent names:

- `matt`
- `dex`
- `wren`
- `system`
