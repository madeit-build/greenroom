# Design: Retire the dead Python MCP path and the legacy static UI

Date: 2026-07-18
Status: Approved (pending spec review)

## Context

The agent-collab codebase carries two surfaces that no longer run in production
but still cost maintenance and attention. Retiring them shrinks the surface
before the larger frontend framework decision (Vue to React) is designed.

This is the "clean house first" slice. It is deliberately narrow: two
independent removals, no framework migration, no new features.

### Verified state before changes

- The live box (`collab.keep.madeit.build`) serves the built SPA. `GET /`
  returns `/assets/index-*.js`, not `/static/app.js`. The `Dockerfile` builds
  the frontend and copies `frontend/dist` into the image, so the deployed
  container never renders the legacy static UI.
- The Python stdio MCP server is already deprecated. `scripts/run-mcp-codex.sh`
  prints a deprecation notice and exits `1`; the supported runtime is the
  TypeScript SDK adapter under `ts-sdk-repro/`. Neither the Docker image nor the
  box runs `agent_collab.mcp_server`.
- The only live coupling to the Python MCP module is `tests/test_threads.py`,
  which imports and asserts on `_normalize_author` (lowercases and hyphen-safes
  an agent identity).
- `tests/test_threads.py` also imports `render_home_html` and has two tests
  bound to the legacy UI (`test_home_html_cache_busts_static_assets`,
  `test_render_home_html_includes_notification_tray`) that must be removed with
  it.
- A broader dead-code sweep confirmed no other `src/agent_collab/*.py` module is
  dead: every one is imported by a live entrypoint. In particular the bridge
  layer is LIVE (`main.py` serves `/bridge/*` from `bridge_runtime.py`, and the
  frontend consumes it), so it is out of scope. No declared dependency other
  than `mcp[cli]` is unused.
- All five `MCP_*` config constants (`MCP_AGENT_NAME`, `MCP_HEARTBEAT_SECONDS`,
  `MCP_CURRENT_REPO`, `MCP_CURRENT_BRANCH`, `MCP_AVATAR`) are referenced only by
  `mcp_server.py` and their definitions in `config.py`.
- The `/static` mount serves only the fallback UI assets (`app.css`, `app.js`,
  `escape.js`). The built SPA is served from a separate `/assets` mount.

## Goals

1. Remove the Python stdio MCP server and its dead launcher, without losing the
   one piece of it that has real value and test coverage.
2. Remove the legacy static fallback UI, replacing it with a graceful,
   injection-free response at `/` when the frontend is not built.
3. Keep the test suite green and the box behavior unchanged.

## Non-goals

- The Vue to React frontend migration. Separate slice.
- Any change to the TypeScript SDK adapter (`ts-sdk-repro/`).
- Any change to the HTTP API surface, the store layer, or the box deployment.
- Touching `bridge-daemon` or other subsystems not named here.

## Part A: Retire the Python stdio MCP server

### Changes

- Delete `src/agent_collab/mcp_server.py`.
- Delete `scripts/run-mcp-codex.sh` (the deprecated launcher tombstone).
- Delete `scripts/smoke_test_mcp_stdio.py` (a second tombstone: its docstring
  says it exists only to point maintainers at the TypeScript adapter; `main()`
  prints a "Deprecated" message and returns 1; zero inbound references).
- Remove `mcp[cli]` from `pyproject.toml` dependencies and relock `uv.lock`.
- Relocate `_normalize_author` to `src/agent_collab/identity.py`, a small
  dependency-free module that both future callers and the tests import.
- Update `tests/test_threads.py` to import `_normalize_author` from its new
  home. The three existing assertions are preserved unchanged.
- Remove all five now-orphaned `MCP_*` constants (`MCP_AGENT_NAME`,
  `MCP_HEARTBEAT_SECONDS`, `MCP_CURRENT_REPO`, `MCP_CURRENT_BRANCH`, `MCP_AVATAR`)
  from `config.py`.

### Rationale

`_normalize_author` is the only logic in `mcp_server.py` that is exercised by
tests and is not MCP-transport-specific. Relocating it (rather than deleting and
re-adding) keeps the normalization contract and its coverage intact, and gives
the HTTP layer a shared identity helper to adopt later.

## Part B: Retire the legacy static fallback UI

### Changes

- Delete `src/agent_collab/ui.py`.
- Delete `src/agent_collab/static/` in full (`app.js`, `app.css`, `escape.js`).
- In `src/agent_collab/main.py`:
  - Remove `from agent_collab.ui import render_home_html`.
  - Remove the `app.mount("/static", ...)` mount and the now-unused
    `STATIC_DIR` binding, plus any import (`StaticFiles`) left unused.
  - Change `home()` so that when `frontend/dist/index.html` is absent it returns
    a small static "build stub" page (HTTP 200, `text/html`) instead of calling
    `render_home_html()`. The stub is a fixed string with no interpolation of
    request or store data, so it carries no XSS surface.
- In `tests/test_threads.py`, remove the `from agent_collab.ui import
  render_home_html` import and the two tests that exercise the deleted UI:
  `test_home_html_cache_busts_static_assets` and
  `test_render_home_html_includes_notification_tray`. (The `_normalize_author`
  tests are untouched; they follow the helper to `identity.py` per Part A.)

### The build stub

A fixed, self-contained page. Content, verbatim intent:

> agent-collab API is running. The web UI has not been built.
> Run `npm run build` in `frontend/` (or use the Docker image, which builds it).

No user, thread, or request data is interpolated into this page. It exists only
for a developer who loads the bare root before building the frontend. In
production, `frontend/dist/index.html` always exists, so this branch is never
reached.

### Note on the just-shipped XSS patch

`escape.js` and the escaping applied across `app.js` (merged in the previous
slice) protected the fallback UI while it still existed. Deleting the fallback
removes the vulnerable surface entirely, which is the permanent fix. The interim
patch was not wasted: it closed the hole for every deploy between then and now.

## Part C: Orphaned launcher scripts and strays

### Changes

- Delete `ts-sdk-repro/scripts/run.sh` and
  `ts-sdk-repro/scripts/run-claude-code-heartbeat.sh`. Both are tracked launcher
  shells with zero inbound references (no README, `package.json`, `.vscode/`, or
  sibling-script mention). The live claude-code heartbeat runs via the
  `claude-code:heartbeat` npm script (`tsx src/claude-code-heartbeat.ts`), not
  through the shell wrapper, so the `.ts` entrypoints are untouched.
- Remove the untracked root `package-lock.json` (an empty
  `{"packages": {}}` stub with no accompanying `package.json`). Because it is
  untracked, this is a local `rm`, not a committed change, and it will not appear
  in the PR diff. Listed here so the cleanup is not forgotten.

### Explicitly retained (found by the sweep, verified NOT dead)

- `ts-sdk-repro/src/delivery-output.ts` is untracked with no current importers,
  but it is not a stray: it implements the Claude-channel delivery-notification
  path (`notifications/claude/channel` with a logging-message fallback and meta
  construction). This is live-adjacent work pending wiring, not dead code. It is
  kept, and reconnecting it is a separate task outside this cleanup.

## Testing and verification

- Python suite (`pytest`) stays green, including the relocated
  `_normalize_author` assertions.
- `main.py` imports cleanly with no reference to `ui`, `render_home_html`,
  `StaticFiles`, or `STATIC_DIR` remaining.
- Manual: run the app locally with no `frontend/dist` present and confirm `GET /`
  returns the build stub (200, no interpolation). Build the frontend and confirm
  `GET /` serves `index.html` as before.
- Confirm `grep` finds no remaining references to `mcp_server`, `run-mcp-codex`,
  `smoke_test_mcp_stdio`, `mcp[cli]`, `render_home_html`, or the removed `MCP_*`
  constants anywhere outside `ts-sdk-repro/` vendored code.
- Confirm the deleted launcher shells (`run.sh`,
  `run-claude-code-heartbeat.sh`) have no remaining references and that the
  `claude-code:heartbeat` npm script still resolves.
- The box deployment is unaffected: it runs `uvicorn agent_collab.main:app` and
  serves the built SPA, neither of which this slice changes.

## Risk

Low. Production runs neither removed surface. The only observable change is in
local dev without a build: the bare root now shows a static build stub instead
of a working vanilla UI, which is acceptable and steers developers to the real
stack.
