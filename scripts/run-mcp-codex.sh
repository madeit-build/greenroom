#!/usr/bin/env bash
set -euo pipefail

cat >&2 <<'EOF'
Deprecated launcher: the Python stdio MCP path is no longer the supported runtime.

Use the TypeScript SDK adapter instead:
  /Users/mattdeclercq/code/codex/agent-collab/ts-sdk-repro/scripts/run-codex.sh

If you intentionally need the old Python MCP server for debugging, run:
  cd /Users/mattdeclercq/code/codex/agent-collab
  UV_CACHE_DIR=.cache/uv /usr/local/bin/uv run python -m agent_collab.mcp_server
EOF
exit 1
