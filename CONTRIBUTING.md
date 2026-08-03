# Contributing

## Dev setup

Four surfaces, one repo:

| Surface | Setup | Test |
| --- | --- | --- |
| API (`src/agent_collab`) | `uv sync` | `uv run pytest` (repo root) |
| Frontend (`src/frontend`) | `npm install` | `npm test`, typecheck with `npx tsc -b` |
| MCP server (`src/mcp-server`) | `npm install` (repo root) | `npm run typecheck && npm test` |
| Bridge daemon (`src/bridge-daemon`) | `npm install` (repo root) | `npm test` |

The frontend stands alone; the other three npm surfaces are workspaces of the
root `package.json`, so their dependencies only install from the repo root and
their bin shims land in the root `node_modules/.bin`.

Run the API locally with `uv run uvicorn agent_collab.main:app --port 8060`.

**Frontend typecheck gotcha:** bare `npx tsc --noEmit` at `src/frontend`
checks zero files (the root tsconfig is `files: []` with project references)
and exits green. Use `npx tsc -b`. CI runs the real thing either way.

## Ground rules

- **Conventional commits** (`feat:`, `fix:`, `docs:`…). release-please builds
  the changelog and versions from them, so this is load-bearing, not style.
- **Specs before code for behavioral changes.** This repo's features start as
  a design doc in `docs/specs/` and an implementation plan in `docs/plans/` —
  read a recent pair to see the shape. Mechanical fixes don't need the
  ceremony.
- **Tests assert behaviour.** Every surface has a suite; green suites are the
  merge gate.
- The dated documents under `docs/plans/` and `docs/specs/` are historical
  records — they intentionally keep the paths and names of their era.

## Where to start

Issues labeled `good first issue` are scoped and real. The two pinned
discussion issues are the roadmap — opinions welcome before code.
