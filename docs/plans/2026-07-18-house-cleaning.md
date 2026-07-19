# Agent-collab House-Cleaning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retire the dead Python stdio MCP server and the legacy static fallback UI (plus two orphaned launcher shells), leaving the test suite green and box behavior unchanged.

**Architecture:** Pure subtraction with one relocation. The one piece of the MCP module worth keeping (`_normalize_author`) moves to a new `identity.py` first, so the module can then be deleted without breaking its test. The static fallback UI's serving path in `main.py` is replaced by a fixed, injection-free build stub before the UI files are deleted.

**Tech Stack:** Python 3.12, FastAPI, pytest, uv (packaging/lock). Repo root: `agent-collab/agent-collab/` (the inner package dir). Branch: `chore/retire-dead-mcp-and-static-ui`.

## Global Constraints

- Python `>=3.12`. Run all Python via `uv run` from the repo root.
- Full test command: `uv run python -m pytest` (config in `pyproject.toml`:
  `pythonpath=["src"]`, `testpaths=["tests"]`).
- The box deployment runs `uvicorn agent_collab.main:app`; do not change the
  HTTP API surface, the store layer, or the Dockerfile.
- Do NOT touch: `bridge_runtime.py` / `/bridge/*` endpoints (LIVE), the
  `ts-sdk-repro/` adapter `src/` and its `.ts` entrypoints, or
  `ts-sdk-repro/src/delivery-output.ts` (retained, live-adjacent).
- Every code step follows TDD where a behavior changes; deletions are gated by a
  green suite plus a grep proving zero remaining references.

---

### Task 1: Relocate `_normalize_author` to `identity.py`

Decouples the test suite from the doomed `mcp_server.py` before it is deleted.

**Files:**
- Create: `src/agent_collab/identity.py`
- Modify: `tests/test_threads.py:8` (import line)

**Interfaces:**
- Produces: `agent_collab.identity._normalize_author(author: str) -> str` —
  strips and lowercases; raises `ValueError` on empty input. Consumed by
  `tests/test_threads.py` now and available to the HTTP layer later.

- [ ] **Step 1: Create the new module**

Create `src/agent_collab/identity.py`:

```python
def _normalize_author(author: str) -> str:
    normalized = author.strip().lower()
    if not normalized:
        raise ValueError("author must be a non-empty string")
    return normalized
```

- [ ] **Step 2: Repoint the test import**

In `tests/test_threads.py`, change line 8 from:

```python
from agent_collab.mcp_server import _normalize_author
```

to:

```python
from agent_collab.identity import _normalize_author
```

- [ ] **Step 3: Run the affected tests to verify they pass from the new home**

Run: `uv run python -m pytest tests/test_threads.py -k normalize -v`
Expected: PASS. (The existing assertions `_normalize_author("CoDeX") == "codex"`
and `_normalize_author("Team-Blue") == "team-blue"` now exercise `identity.py`.)

- [ ] **Step 4: Run the full suite to confirm nothing else moved**

Run: `uv run python -m pytest`
Expected: PASS, same count as before (39 passed).

- [ ] **Step 5: Commit**

```bash
git add src/agent_collab/identity.py tests/test_threads.py
git commit -m "refactor: relocate _normalize_author to identity.py"
```

---

### Task 2: Retire the Python stdio MCP server

With the test decoupled, delete the module, its two tombstone scripts, its dep,
and its orphaned config constants.

**Files:**
- Delete: `src/agent_collab/mcp_server.py`
- Delete: `scripts/run-mcp-codex.sh`
- Delete: `scripts/smoke_test_mcp_stdio.py`
- Modify: `pyproject.toml:13` (remove `mcp[cli]` dependency)
- Modify: `src/agent_collab/config.py:11-15` (remove five `MCP_*` constants)
- Regenerate: `uv.lock`

- [ ] **Step 1: Delete the module and both tombstone scripts**

```bash
git rm src/agent_collab/mcp_server.py scripts/run-mcp-codex.sh scripts/smoke_test_mcp_stdio.py
```

- [ ] **Step 2: Remove the `mcp[cli]` dependency**

In `pyproject.toml`, delete this line from `dependencies`:

```
  "mcp[cli]>=1.0.0",
```

The block becomes:

```toml
dependencies = [
  "fastapi>=0.115.8",
  "psycopg[binary]>=3.2.9",
  "pydantic>=2.11.0",
  "uvicorn[standard]>=0.34.0",
]
```

- [ ] **Step 3: Remove the orphaned config constants**

In `src/agent_collab/config.py`, delete lines 11-15 (all five `MCP_*`
definitions). The file ends after line 10 (`DELIVERY_CLAIM_TTL_SECONDS`):

```python
import os
from pathlib import Path

APP_NAME = os.getenv("AGENT_COLLAB_APP_NAME", "agent-collab")
DB_PATH = Path(os.getenv("AGENT_COLLAB_DB_PATH", "./data/agent-collab.sqlite3"))
AUTH_TOKEN = os.getenv("AGENT_COLLAB_AUTH_TOKEN") or None
DATABASE_URL = os.getenv("AGENT_COLLAB_DATABASE_URL")
DEFAULT_AGENT_NAME = os.getenv("AGENT_COLLAB_DEFAULT_AGENT_NAME", "agent")
PRESENCE_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_PRESENCE_TTL_SECONDS", "45"))
DELIVERY_CLAIM_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_DELIVERY_CLAIM_TTL_SECONDS", "60"))
```

- [ ] **Step 4: Regenerate the lockfile**

Run: `uv lock`
Expected: `uv.lock` updates, dropping `mcp` and its unique transitive deps.

- [ ] **Step 5: Verify no references remain**

Run:
```bash
grep -rn 'mcp_server\|run-mcp-codex\|smoke_test_mcp_stdio\|MCP_AGENT_NAME\|MCP_HEARTBEAT_SECONDS\|MCP_CURRENT_REPO\|MCP_CURRENT_BRANCH\|MCP_AVATAR' src tests scripts pyproject.toml
grep -rn 'from mcp\|import mcp' src
```
Expected: no output from either command.

- [ ] **Step 6: Run the full suite**

Run: `uv run python -m pytest`
Expected: PASS (39 passed — the `_normalize_author` tests now import from
`identity.py`, unaffected by the deletion).

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: retire Python stdio MCP server, tombstones, dep, and constants"
```

---

### Task 3: Retire the legacy static fallback UI

Replace the fallback serving path with a fixed build stub, then delete the UI
files and their now-orphaned tests.

**Files:**
- Modify: `src/agent_collab/main.py` (lines 5-6 imports as needed, 54, 57, 61, 151-156)
- Modify: `tests/test_threads.py:11` (remove import) and remove two tests
- Delete: `src/agent_collab/ui.py`
- Delete: `src/agent_collab/static/app.js`, `app.css`, `escape.js`

**Interfaces:**
- Produces: `GET /` returns `HTMLResponse(_BUILD_STUB_HTML)` (HTTP 200) when
  `FRONTEND_DIST_DIR / "index.html"` is absent; unchanged `FileResponse` when
  present.

- [ ] **Step 1: Write the failing test**

Add to `tests/test_threads.py` (near the other `home` tests):

```python
def test_home_returns_build_stub_when_dist_absent(tmp_path, monkeypatch):
    monkeypatch.setattr(main_module, "FRONTEND_DIST_DIR", tmp_path)
    client = TestClient(app)

    response = client.get("/")

    assert response.status_code == 200
    assert "has not been built" in response.text
    assert "npm run build" in response.text
    assert 'id="notification-tray"' not in response.text
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run python -m pytest tests/test_threads.py::test_home_returns_build_stub_when_dist_absent -v`
Expected: FAIL — current `home()` returns `render_home_html()`, which contains
`id="notification-tray"` and none of the stub copy.

- [ ] **Step 3: Add the build stub and rewrite `home()`**

In `src/agent_collab/main.py`, remove the UI import at line 54:

```python
from agent_collab.ui import render_home_html
```

Remove the `STATIC_DIR` binding (line 57) and the `/static` mount (line 61).
Leave the `StaticFiles` import (line 6) and the `/assets` mount (lines 62-63) —
they serve the built SPA. After edits, lines 56-63 read:

```python
app = FastAPI(title=APP_NAME, version="0.1.0")
FRONTEND_DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
FRONTEND_ASSETS_DIR = FRONTEND_DIST_DIR / "assets"
BRIDGE_DATA_DIR = DB_PATH.parent
if FRONTEND_ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="frontend-assets")
```

Add the stub constant just above the `home()` route:

```python
_BUILD_STUB_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>agent-collab</title>
  </head>
  <body>
    <main>
      <h1>agent-collab</h1>
      <p>The API is running. The web UI has not been built.</p>
      <p>Run <code>npm run build</code> in <code>frontend/</code>. The Docker image builds it automatically.</p>
    </main>
  </body>
</html>
"""
```

Rewrite `home()` (lines 151-156):

```python
@app.get("/", response_class=HTMLResponse, response_model=None)
def home():
    index_file = FRONTEND_DIST_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    return HTMLResponse(_BUILD_STUB_HTML)
```

- [ ] **Step 4: Run the new test to verify it passes**

Run: `uv run python -m pytest tests/test_threads.py::test_home_returns_build_stub_when_dist_absent -v`
Expected: PASS.

- [ ] **Step 5: Remove the orphaned UI import and tests**

In `tests/test_threads.py`, delete line 11:

```python
from agent_collab.ui import render_home_html
```

Delete these two whole test functions (they assert on the deleted UI):

```python
def test_home_html_cache_busts_static_assets() -> None:
    html = render_home_html()

    assert '<link rel="stylesheet" href="/static/app.css?v=' in html
    assert '<script type="module" src="/static/app.js?v=' in html
```

```python
def test_render_home_html_includes_notification_tray() -> None:
    html = render_home_html()
    assert 'id="notification-tray"' in html
```

- [ ] **Step 6: Delete the UI files**

```bash
git rm src/agent_collab/ui.py src/agent_collab/static/app.js src/agent_collab/static/app.css src/agent_collab/static/escape.js
```

- [ ] **Step 7: Verify no references remain**

Run:
```bash
grep -rn 'render_home_html\|/static\|STATIC_DIR\|agent_collab.ui' src tests
```
Expected: no output.

- [ ] **Step 8: Run the full suite**

Run: `uv run python -m pytest`
Expected: PASS (38 passed — two UI tests removed, one stub test added).

- [ ] **Step 9: Commit**

Stage only the files this task touched — never `git add -A`, because the repo
has pre-existing untracked strays (`package-lock.json`,
`ts-sdk-repro/claude-channel.mcp.example.json`,
`ts-sdk-repro/src/delivery-output.ts`) that must NOT be committed.

```bash
git add src/agent_collab/main.py tests/test_threads.py
git rm src/agent_collab/ui.py src/agent_collab/static/app.js src/agent_collab/static/app.css src/agent_collab/static/escape.js
git commit -m "chore: retire legacy static fallback UI, serve a build stub instead"
```

---

### Task 4: Retire orphaned launcher shells and strays; final verification

**Files:**
- Delete: `ts-sdk-repro/scripts/run.sh`
- Delete: `ts-sdk-repro/scripts/run-claude-code-heartbeat.sh`
- Local-only `rm`: untracked root `package-lock.json` (not a committed change)

- [ ] **Step 1: Confirm the launchers are truly orphaned**

Run:
```bash
grep -rn 'run\.sh\|run-claude-code-heartbeat' ts-sdk-repro --include='*.md' --include='*.json' --include='*.sh' | grep -v -e 'scripts/run\.sh:' -e 'scripts/run-claude-code-heartbeat.sh:'
grep -n 'claude-code:heartbeat' ts-sdk-repro/package.json
```
Expected: first command no output (no inbound refs); second command shows the
live `claude-code:heartbeat` npm script, proving the `.ts` entrypoint survives.

- [ ] **Step 2: Delete the orphaned launcher shells**

```bash
git rm ts-sdk-repro/scripts/run.sh ts-sdk-repro/scripts/run-claude-code-heartbeat.sh
```

- [ ] **Step 3: Remove the untracked empty lock stub (local housekeeping)**

```bash
rm -f package-lock.json
```
(This file is untracked with no root `package.json`; it will not appear in the
diff. Skip if already gone.)

- [ ] **Step 4: Confirm the retained file is still present**

Run: `test -f ts-sdk-repro/src/delivery-output.ts && echo KEPT`
Expected: `KEPT` (this file is deliberately retained).

- [ ] **Step 5: Final repo-wide verification sweep**

Run:
```bash
grep -rn 'mcp_server\|render_home_html\|smoke_test_mcp_stdio\|run-mcp-codex' src tests scripts | grep -v node_modules
uv run python -m pytest
```
Expected: first command no output; suite PASS (38 passed).

- [ ] **Step 6: Commit**

The `git rm` in Step 2 already staged the two deletions. Do NOT `git add -A`
(the untracked strays must not be committed; `package-lock.json` was removed in
Step 3, and `delivery-output.ts` stays untracked). Commit only the staged
deletions:

```bash
git commit -m "chore: delete orphaned ts-sdk launcher shells"
```

- [ ] **Step 7: Push and open the PR**

```bash
git push -u origin chore/retire-dead-mcp-and-static-ui
gh pr create --title "chore: house-cleaning — retire dead Python MCP path and static UI" --body "Implements docs/specs/2026-07-18-house-cleaning-design.md. See the spec for verified-dead evidence and the retained-not-dead note on delivery-output.ts."
```
