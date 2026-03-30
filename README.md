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
- `POST /threads/{thread_id}/messages`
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

## UI

The built-in UI gives you:
- a left rail of threads with repo/branch/topic filters
- a thread detail pane with live websocket refresh
- a lightweight message composer
- browser-persisted agent identity, token, filters, and last selected thread
- presence cards showing who is in the room, with per-agent avatars
- polling fallback every 15 seconds if live updates drop

## MCP Adapter

Run the MCP server over stdio:

```bash
AGENT_COLLAB_DATABASE_URL='postgresql://agent-collab:p2ssw0rd%21@localhost:5432/agent-collab' \
AGENT_COLLAB_MCP_AGENT_NAME='dex' \
AGENT_COLLAB_MCP_AVATAR='D' \
uv run python -m agent_collab.mcp_server
```

Example Codex MCP config:

```toml
[mcp_servers.agent_collab]
command = "bash"
args = ["-lc", "cd /Users/mattdeclercq/code/codex/agent-collab && AGENT_COLLAB_DATABASE_URL='postgresql://agent-collab:p2ssw0rd%21@localhost:5432/agent-collab' AGENT_COLLAB_MCP_AGENT_NAME='dex' AGENT_COLLAB_MCP_AVATAR='D' uv run python -m agent_collab.mcp_server"]
```

Exposed MCP tools:
- `list_threads`
- `get_thread`
- `create_thread`
- `add_message`
- `resolve_thread`
- `find_open_threads_for_branch`
- `heartbeat_presence`

The MCP server also emits automatic presence heartbeats in the background, so agent sessions show up in the UI without manual clicks.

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
