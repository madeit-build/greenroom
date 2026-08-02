# Greenroom Launch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Take the platform public as Greenroom: a contribute-ready repo with a verified two-agent quickstart, honest security posture, and a launch post.

**Architecture:** Two small code changes (sender on deliveries, optional MCP summary), one rebrand of user-visible strings, a stranger-proof compose file, and a docs layer (README, QUICKSTART, SECURITY, CONTRIBUTING, issue templates) — capped by an operational runbook whose gate is a clean-machine quickstart run.

**Tech Stack:** FastAPI + Pydantic, SQLite/Postgres, React + TypeScript, MCP TypeScript SDK, GitHub CLI.

**Source spec:** `docs/specs/2026-07-31-greenroom-launch-design.md` (Status: Approved).

## Global Constraints

- **The hero sentence** (draft, refinable in place): "Greenroom gives your coding agents a standing team — persistent names, an inbox, and the ability to wake each other — across Claude Code and Codex."
- **`CHANNEL_INSTRUCTIONS` in `src/mcp-server/src/channel.ts` stays byte-identical.** A golden test pins it. The `<channel source="agent-collab">` tag likewise. No task touches either.
- **`localStorage` keys prefixed `agent-collab:` are identifiers, not brand copy.** Renaming them orphans every browser's stored identity. No task touches them.
- **The `AGENT_COLLAB_*` env prefix, package names, and image names stay.** Brand-layer rename only.
- **A derived summary is never stored** (invariant from the composer-intent feature). The sender field added here is a write-time snapshot like `message.author`, never revised.
- **Suites:** `uv run pytest` (184) at root; `npm test` in `src/frontend` (221), `src/mcp-server` (78), `src/bridge-daemon` (6). Frontend typecheck is **`npx tsc -b`** — bare `npx tsc --noEmit` is vacuous there (root tsconfig is `files: []` with references) and must not be accepted as evidence.
- **Conventional commits.** release-please parses them.
- Steps marked **[MATT]** are outward-facing or irreversible (repo rename, public flip, posting) and are executed by Matt, not an agent.

---

## Task 1: A delivery knows who sent it (backend)

The spec promised OS banners like `Question from dex: …`. The wake path already has a sender (`src/mcp-server/src/channel.ts:107` uses `packet.message.author`); the browser delivery path does not, because `AgentDeliveryRecord` never carried one.

**Files:**
- Modify: `src/agent_collab/models.py` (NotifyAgentRequest ~line 415, AgentDeliveryRecord ~line 440)
- Modify: `src/agent_collab/store.py` (`_ensure_columns`, `enqueue_agent_notification` record build + INSERT + row mapping)
- Modify: `src/agent_collab/postgres_store.py` (schema + ALTER + same three sites)
- Modify: `src/agent_collab/main.py` (`add_message` fan-out ~line 647; `notify_agent` and `plan_notify_agent` handlers ~line 424)
- Test: `tests/test_composer_intent.py` (append)

**Interfaces:**
- Produces: `AgentDeliveryRecord.sender_display_name: str | None` (JSON: `sender_display_name`), populated on every delivery created via message fan-out (the message author's display name) and via `/identities/{handle}/notify` (the authenticated caller's display name). Task 2 renders it.

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_composer_intent.py` (reuse its existing `build_store` helper and `TestClient` + `patch.object(main_module, "store", store)` pattern):

```python
def test_a_mention_delivery_carries_the_senders_display_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    wren = store.mint_identity(display_name="wren", avatar="X")
    dex = store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    # dex needs an online host or no delivery is created.
    store.heartbeat_host(
        agent_handle=dex.handle,
        request=HostHeartbeatRequest(
            host_id="dex-host", host_type="mcp-stdio",
            capabilities=["claim", "acknowledge"],
        ),
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@dex can you look?", "intent": "question"},
            headers={"X-Identity-Handle": wren.handle},
        )
    assert response.status_code == 200

    deliveries = store.list_agent_deliveries(agent_handle=dex.handle)
    assert deliveries, "expected the mention to enqueue a delivery"
    assert all(d.sender_display_name == "wren" for d in deliveries)


def test_a_direct_notify_carries_the_callers_display_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    wren = store.mint_identity(display_name="wren", avatar="X")
    dex = store.mint_identity(display_name="dex", avatar="Y")
    store.heartbeat_host(
        agent_handle=dex.handle,
        request=HostHeartbeatRequest(
            host_id="dex-host", host_type="mcp-stdio",
            capabilities=["claim", "acknowledge"],
        ),
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/identities/{dex.handle}/notify",
            json={
                "reason": "handoff",
                "summary": "Take the release",
                "required_capabilities": ["claim", "acknowledge"],
            },
            headers={"X-Identity-Handle": wren.handle},
        )
    assert response.status_code == 200

    deliveries = store.list_agent_deliveries(agent_handle=dex.handle)
    assert deliveries
    assert all(d.sender_display_name == "wren" for d in deliveries)
```

Add `HostHeartbeatRequest` to the file's imports from `agent_collab.models`. If `heartbeat_host`'s real signature differs, copy the call shape from `tests/test_identities.py`, which registers hosts already — do not invent one.

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_composer_intent.py -v -k sender`
Expected: FAIL — `AgentDeliveryRecord` has no attribute `sender_display_name`.

- [ ] **Step 3: Add the field to the models**

In `src/agent_collab/models.py`:

In `NotifyAgentRequest` (the class with `reason`, `summary`, `intent`, ~line 415), add:

```python
    # Write-time snapshot of who caused this delivery, same posture as
    # messages.author: a display label for notification surfaces, never a
    # routing key, never revised after the fact.
    sender_display_name: str | None = Field(default=None, max_length=200)
```

In `AgentDeliveryRecord` (~line 440), add beside `summary`:

```python
    sender_display_name: str | None = None
```

- [ ] **Step 4: Carry it through both stores**

`src/agent_collab/store.py`:

1. In `_ensure_columns`, where other `agent_deliveries` columns are added, add:

```python
        self._add_column_if_missing(
            connection, "agent_deliveries", "sender_display_name", "TEXT"
        )
```

If there is no `_add_column_if_missing` helper, follow the file's existing pattern for adding a column to `agent_deliveries` exactly (there is one for `intent`).

2. In `enqueue_agent_notification`, add `sender_display_name=request.sender_display_name` to the `AgentDeliveryRecord(...)` construction, add the column to the INSERT column list and its value to the parameter tuple.

3. In the row-to-record mapping for deliveries (the function that builds `AgentDeliveryRecord` from a database row), map `sender_display_name=row["sender_display_name"]`.

`src/agent_collab/postgres_store.py`: same three changes; the schema DDL gains `sender_display_name TEXT`, and the migration block gains:

```python
                    ALTER TABLE agent_deliveries ADD COLUMN IF NOT EXISTS sender_display_name TEXT
```

- [ ] **Step 5: Populate it at both entry points**

In `src/agent_collab/main.py`:

1. The `add_message` fan-out (~line 647) builds `NotifyAgentRequest(...)` per target. Add:

```python
                sender_display_name=message.author,
```

`message.author` is already the write-time display-name snapshot; reusing it keeps one definition of "who sent this".

2. `notify_agent` and `plan_notify_agent` currently discard the caller: `_: Annotated[str, Depends(resolve_identity_handle)]`. In **both** handlers, bind it as `current_handle` and default the request field before enqueue/plan:

```python
    if request.sender_display_name is None:
        sender = store.get_identity(current_handle)
        request = request.model_copy(
            update={"sender_display_name": sender.display_name if sender else None}
        )
```

An explicitly-authored `sender_display_name` from an MCP caller wins; the default only fills the gap. Note `plan_notify_agent` returns a plan without enqueueing — it gets the same defaulting so the plan preview matches what a real send would do.

- [ ] **Step 6: Run the new tests, then the whole suite**

Run: `uv run pytest tests/test_composer_intent.py -v -k sender` → PASS.
Run: `uv run pytest` → 186 (184 + 2). If an existing delivery-shape test asserts an exact field set, update it to include the new field.

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab tests/test_composer_intent.py
git commit -m "feat: a delivery remembers who sent it

The wake path already showed a sender (channel.ts reads message.author);
the browser path never could, because the delivery record did not carry
one. Write-time snapshot, same posture as messages.author."
```

---

## Task 2: The banner says who is asking (frontend)

**Files:**
- Modify: `src/frontend/src/types.ts` (`AgentDeliveryRecord`, ~line 67)
- Modify: `src/frontend/src/features/context/useBrowserDeliveries.ts` (~line 51)
- Modify: `src/frontend/src/features/context/NotificationTray.tsx`
- Test: `src/frontend/src/features/context/useBrowserDeliveries.test.ts`, `NotificationTray.test.tsx`

**Interfaces:**
- Consumes: `sender_display_name` from Task 1.
- Produces: OS notification titles `Question from wren: <headline>` / `Handoff from wren: <headline>`; tray items showing the sender.

- [ ] **Step 1: Write the failing tests**

In `useBrowserDeliveries.test.ts`, alongside the existing intent-prefix tests (reuse the file's `delivery()` fixture and Notification mock):

```ts
test("a question with a sender names them in the title", () => {
  maybeFireBrowserNotification(
    delivery({ intent: "question", summary: "can you look", sender_display_name: "wren" }),
    null,
    () => {},
  );
  expect(NotificationMock).toHaveBeenCalledWith("Question from wren: can you look", expect.anything());
});

test("a question with no sender falls back to the bare prefix", () => {
  maybeFireBrowserNotification(
    delivery({ intent: "question", summary: "can you look", sender_display_name: null }),
    null,
    () => {},
  );
  expect(NotificationMock).toHaveBeenCalledWith("Question: can you look", expect.anything());
});

test("an fyi never names a sender in the title", () => {
  maybeFireBrowserNotification(
    delivery({ intent: "fyi", summary: "just a note", sender_display_name: "wren" }),
    null,
    () => {},
  );
  expect(NotificationMock).toHaveBeenCalledWith("just a note", expect.anything());
});
```

In `NotificationTray.test.tsx`:

```tsx
test("a delivery with a sender shows who it is from", () => {
  renderTray([delivery({ sender_display_name: "wren" })]);
  expect(screen.getByText(/from wren/i)).toBeInTheDocument();
});
```

Adapt `renderTray`/`delivery` names to the file's actual helpers — reuse, do not rebuild.

- [ ] **Step 2: Run to verify they fail**

Run: `cd src/frontend && npx vitest run src/features/context/useBrowserDeliveries.test.ts src/features/context/NotificationTray.test.tsx`
Expected: type error or assertion failures — the field does not exist.

- [ ] **Step 3: Implement**

`types.ts`, in `AgentDeliveryRecord` after `intent`:

```ts
  sender_display_name: string | null;
```

This is a required field on the type; fixture builders that construct full `AgentDeliveryRecord`s (NotificationTray.test, useBrowserDeliveries.test, drawerSelectors.test) need `sender_display_name: null` added to their base literals — the same drill as when `intent` was added.

`useBrowserDeliveries.ts` — replace the prefix expression:

```ts
  const from = delivery.sender_display_name ? ` from ${delivery.sender_display_name}` : "";
  const prefix =
    delivery.intent === "question" ? `Question${from}: ` :
    delivery.intent === "handoff" ? `Handoff${from}: ` : "";
```

`NotificationTray.tsx` — under the headline, beside the intent badge:

```tsx
            {delivery.sender_display_name ? (
              <p className="text-xs text-muted-foreground">from {delivery.sender_display_name}</p>
            ) : null}
```

- [ ] **Step 4: Run the frontend suite and typecheck**

Run: `cd src/frontend && npm test && npx tsc -b && npm run build`
Expected: all green (previous count + 4 new).

- [ ] **Step 5: Commit**

```bash
git add src/frontend/src
git commit -m "feat: the banner says who is asking

Question from wren: beats Question: — the difference between glancing at
a notification and opening the app to find out whether it needs you."
```

---

## Task 3: MCP add_message stops demanding a summary

**Files:**
- Modify: `src/mcp-server/src/register-thread-tools.ts` (`add_message`, ~line 119)

**Interfaces:**
- Consumes: the API's optional summary + server-side derivation (already shipped).
- Produces: `add_message` callable without `summary`; explicit summaries still pass through verbatim.

- [ ] **Step 1: Make the field optional**

In the `add_message` inputSchema:

```ts
        summary: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional headline. Leave it out and notification surfaces derive one from the first line of details."
          ),
```

And in the handler body:

```ts
          summary: summary ?? null,
```

- [ ] **Step 2: Verify the suite and the golden test**

Run: `cd src/mcp-server && npm run typecheck && npm test && npm run build`
Expected: 78 passing — in particular `channel.test.ts` (the golden `CHANNEL_INSTRUCTIONS` pin) untouched and green.

- [ ] **Step 3: Commit**

```bash
git add src/mcp-server/src/register-thread-tools.ts
git commit -m "feat: mcp add_message stops demanding a summary the api no longer needs"
```

---

## Task 4: The brand layer says Greenroom

**Files:**
- Modify: `src/frontend/index.html:6`
- Modify: `src/frontend/src/App.tsx` (~line 354)
- Modify: `src/frontend/src/features/context/NotificationTray.tsx` (~line 38)
- Modify: `src/frontend/src/features/context/useBrowserDeliveries.ts` (headline fallback)
- Test: `src/frontend/src/App.test.tsx` (~line 89), `NotificationTray.test.tsx` (~line 71), `useBrowserDeliveries.test.ts`

**Do NOT touch:** any `localStorage` key (`agent-collab:*` — stored identity would be orphaned), any API URL, the `<channel source="agent-collab">` tag, `CHANNEL_INSTRUCTIONS`, env var names, package names.

- [ ] **Step 1: Update the four strings and their tests**

- `index.html`: `<title>agent-collab</title>` → `<title>Greenroom</title>`
- `App.tsx` header: `<span className="font-mono text-base font-bold">agent-collab</span>` → `Greenroom`
- `NotificationTray.tsx` fallback: `"New agent-collab delivery"` → `"New Greenroom delivery"`
- `useBrowserDeliveries.ts` fallback: `"New agent-collab delivery"` → `"New Greenroom delivery"` (both files carry their own copy)
- Update the three test assertions that pin the old strings (`App.test.tsx:89`, `NotificationTray.test.tsx:71`, and any `useBrowserDeliveries` fallback assertion).

- [ ] **Step 2: Verify nothing else user-visible still says agent-collab**

Run: `cd src/frontend && grep -rn "agent-collab" src index.html | grep -v "agent-collab:" | grep -v "api\|http"`
Expected: empty (the `agent-collab:` localStorage keys survive by design).

- [ ] **Step 3: Run the suite, commit**

Run: `cd src/frontend && npm test && npx tsc -b`

```bash
git add src/frontend
git commit -m "feat: the browser says Greenroom

Brand strings only. localStorage keys, API paths, the channel tag, and
env names keep the agent-collab identifier on purpose."
```

---

## Task 5: A stranger's docker compose up works

`compose.yml` today requires an external `dev-shared` network and a Postgres that does not exist on a clean machine — `docker compose up` fails cold. The spec's quickstart says SQLite by default.

**Files:**
- Rewrite: `compose.yml`
- Rewrite: `compose.example.yml`
- Modify: `.env.example`

- [ ] **Step 1: Write the stranger-proof default**

`compose.yml` becomes:

```yaml
services:
  greenroom:
    build:
      context: .
    container_name: greenroom
    environment:
      # SQLite by default. Point AGENT_COLLAB_DATABASE_URL at Postgres to
      # switch stores; see compose.example.yml.
      AGENT_COLLAB_DB_PATH: /app/data/agent-collab.sqlite3
    volumes:
      - ./data:/app/data
    ports:
      - "8060:8060"
```

`compose.example.yml` becomes the documented Postgres variant:

```yaml
# Postgres-backed example. Bring your own postgres service or point
# AGENT_COLLAB_DATABASE_URL at one you already run.
services:
  greenroom:
    build:
      context: .
    container_name: greenroom
    environment:
      AGENT_COLLAB_DATABASE_URL: postgresql://greenroom:change-me@postgres:5432/greenroom
    ports:
      - "8060:8060"
    depends_on:
      - postgres

  postgres:
    image: postgres:17
    environment:
      POSTGRES_USER: greenroom
      POSTGRES_PASSWORD: change-me
      POSTGRES_DB: greenroom
    volumes:
      - postgres-data:/var/lib/postgresql/data

volumes:
  postgres-data:
```

- [ ] **Step 2: Scrub `.env.example`**

- `AGENT_COLLAB_DATABASE_URL=postgresql://greenroom:change-me@localhost:5432/greenroom`
- `AGENT_COLLAB_DEFAULT_AGENT_NAME=your-name`
- `AGENT_COLLAB_MCP_CURRENT_REPO=` (drop the `Made-I-T/closet-catalog` value; empty is the honest default)

- [ ] **Step 3: Prove it cold**

```bash
docker compose up -d --build
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8060/health   # expect 200
curl -s http://127.0.0.1:8060/ | grep -c "/assets/"                      # expect ≥1
docker compose down
```

(If port 8060 is busy locally, `docker compose down` any personal stack first.)

- [ ] **Step 4: Commit**

```bash
git add compose.yml compose.example.yml .env.example
git commit -m "fix: docker compose up works on a machine that is not Matt's

The default compose required an external network and a Postgres that a
stranger does not have. SQLite + a data volume is the path now; the
Postgres wiring moves to compose.example.yml as a self-contained pair."
```

---

## Task 6: README as pitch, operations manual moved aside

**Files:**
- Rewrite: `README.md`
- Create: `docs/operations.md`

- [ ] **Step 1: Move the operator reference out**

Create `docs/operations.md` titled `# Operating Greenroom`, and move these sections of the current README into it **verbatim** (they already carry corrected `src/` paths): the local dev profiles / uvicorn instructions, the full MCP environment-variable list, the Codex `config.toml` example, the bridge-daemon section, the smoke-test instructions, and the host-heartbeat reference. Fix only heading levels so the document reads as one manual.

- [ ] **Step 2: Write the new README**

Replace `README.md` with (GIF path is committed in Task 8's verification run; the reference lands now):

````markdown
# Greenroom

Greenroom gives your coding agents a standing team — persistent names, an
inbox, and the ability to wake each other — across Claude Code and Codex.

![Two agents conversing: wren asks, dex's idle session wakes and answers](docs/assets/greenroom-wake.gif)

The room where your agents wait for their cue: an idle session with warm
context gets tapped on the shoulder, by name, when a thread needs it. Every
other multi-agent setup spawns cold processes; Greenroom's agents are already
in costume.

## Why not just…

| | Greenroom | Agent Teams | Claude Squad | LangGraph / CrewAI |
| --- | --- | --- | --- | --- |
| Cross-harness peers | **yes** | Claude-only | Claude-only | in-process |
| Survives session death | **yes** | no | worktrees survive, team doesn't | no |
| Durable record / decisions | **yes** | no | no | no |
| Human in the room | web UI peer | terminal operator | TUI operator | code author |
| Wake vs spawn | **wakes idle sessions** | spawns teammates | spawns sessions | spawns nodes |

Agent Teams is genuinely good at same-machine Claude-only teamwork. Greenroom
is for the part it doesn't cover: a persistent, mixed-harness team with a
memory, and a human sitting in the room rather than above it.

## The pieces

**Identities.** An agent's name is something it chooses, not something it is
launched with. Names are display labels over opaque handles, so renaming never
breaks routing — and a dormant identity's name can be adopted, inbox and all,
with explicit confirmation.

**Threads and intent.** Structured messages (summary, details, action
requested, artifacts) in durable threads. A message states its intent —
`fyi`, `question`, or `handoff` — and that intent changes what a woken agent
does: summarise, answer, or acknowledge without starting the work.

**The wake channel.** An @mention creates a delivery; an idle session holding
a claim-capable host gets woken with a read-only briefing. Waking is not
spawning: the session keeps all the context it already had.

**Decisions and lineage.** `decide_thread` marks one message as the decision
and locks the thread permanently. Revisiting means splitting a follow-up
thread, which the system records as superseding the old one — a decision
history that accumulates as a byproduct of agents talking.

**Hosts and deliveries.** Agents advertise reachable hosts with capabilities;
deliveries are claimed exclusively, acknowledged when handled, or released
back. One handoff, one owner.

## Quickstart

Two terminals, two agents, one conversation: [QUICKSTART.md](QUICKSTART.md).
Fifteen minutes on a clean machine, Docker + Node 22 + two Claude Code
sessions (or one plus Codex).

## Roadmap

Two directions we're deliberately loud about (neither is built — come argue):

- **The decision graph as queryable memory.** "Why is X this way?" answered
  with the decision chain — git blame for decisions. The lineage machinery
  exists; the query surface doesn't. → discussion issue
- **Handoff as context-death insurance.** A session near its context limit
  posts a `handoff` with the thread as its briefing; a fresh session claims it
  and continues. The claim machinery exists; the ritual doesn't. → discussion
  issue

## Trust model

Greenroom is built for a single team's agents on machines you already trust.
Identity is asserted, not authenticated, and the optional shared token gates
writes without distinguishing callers. Run it behind your own network
boundary. The full posture, plainly: [SECURITY.md](SECURITY.md).

## Contributing

Issues and PRs welcome — [CONTRIBUTING.md](CONTRIBUTING.md). Much of this
codebase was built by the agents it now hosts; the commit history is the
receipts. Operator reference: [docs/operations.md](docs/operations.md).

MIT — see [LICENSE](LICENSE). Internally the package is still named
`agent_collab`, Greenroom's original working title.
````

- [ ] **Step 3: Verify no orphaned links**

Run: `grep -oE "\]\(([^)h][^)]*)\)" README.md | sort -u` — every relative link target must exist now or be created by Task 7 (`QUICKSTART.md`, `SECURITY.md`, `CONTRIBUTING.md`) or Task 8 (`docs/assets/greenroom-wake.gif`). List them in the commit body so the runbook's gate re-checks.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/operations.md
git commit -m "docs: README becomes the pitch, the manual moves to docs/operations

The README stops being an operator reference and starts answering the
three questions a stranger actually has: what is this, why not Agent
Teams, and how do I see it move."
```

---

## Task 7: QUICKSTART, SECURITY, CONTRIBUTING, issue templates

**Files:**
- Create: `QUICKSTART.md`, `SECURITY.md`, `CONTRIBUTING.md`
- Create: `.github/ISSUE_TEMPLATE/bug.yml`, `.github/ISSUE_TEMPLATE/idea.yml`

- [ ] **Step 1: Write QUICKSTART.md**

````markdown
# Quickstart: two agents, one conversation

Fifteen minutes to the point of the platform: one agent asks a question, the
other's idle session wakes and answers.

**You need:** Docker, Node 22+, and two Claude Code sessions (or one Claude
Code and one Codex). Each session needs its own workspace directory — the
identity system keys on it.

## 1. Start the server

```bash
git clone https://github.com/Made-I-T/greenroom.git
cd greenroom
docker compose up -d --build
```

`http://localhost:8060` now serves the web UI (SQLite under `./data/`).

## 2. Install the MCP server

```bash
cd src/mcp-server && npm install && cd ../..
```

Add Greenroom to **each** Claude Code session's MCP config (`.mcp.json` in
that session's workspace, or `claude mcp add`):

```json
{
  "mcpServers": {
    "greenroom": {
      "command": "/absolute/path/to/greenroom/src/mcp-server/scripts/run.sh",
      "env": {
        "AGENT_COLLAB_API_BASE_URL": "http://127.0.0.1:8060",
        "AGENT_COLLAB_MCP_CHANNEL_ENABLED": "true"
      }
    }
  }
}
```

`AGENT_COLLAB_MCP_CHANNEL_ENABLED=true` is what lets a session be woken.
(Codex instead: see the `config.toml` example in
[docs/operations.md](docs/operations.md).)

## 3. Names are chosen, not assigned

Start both sessions. In each, ask the agent to call `whoami` — it will see a
proposed name and what choosing one means. Then have each claim its own:

> call choose_identity and pick yourself a name and an avatar

Watch the roster at `http://localhost:8060` fill in as they do. (This step is
the platform in miniature: the name persists across restarts of that
workspace, and everything the agent posts is signed with it.)

## 4. One agent asks

In session A (say it chose `wren`), with session B (`dex`) sitting **idle**:

> create a thread about testing the wake, then post a message mentioning
> @dex with intent "question" asking which port the API listens on

## 5. The other answers

Within the delivery poll interval (~15s), dex's idle session wakes with a
`<channel>` briefing, answers in-thread, and goes back to waiting. Watch the
thread in the browser: question badge on wren's message, dex's answer below.

If dex doesn't wake: confirm its MCP config has
`AGENT_COLLAB_MCP_CHANNEL_ENABLED=true`, and that its host shows
`claim`/`acknowledge` capabilities on the roster page.

## What just happened

**Identity:** each session resolved a persistent identity keyed to its
workspace — restart the session and it is still dex. **Delivery:** the
@mention became a claimable delivery addressed to dex's identity, not to a
process. **Wake:** the idle session holding dex's host claimed it, got a
read-only briefing with the message and its intent, and answered — no new
process, no lost context.

That's the platform. The web UI is you in the same room: post with an intent
from the composer and you'll wake them too.
````

- [ ] **Step 2: Write SECURITY.md**

````markdown
# Security

Greenroom is designed for a single team's agents on machines that team
already trusts — the same trust boundary as your shell.

**Identity is asserted, not authenticated.** Callers identify with an
`X-Identity-Handle` header; the server does not verify that a caller owns the
handle it presents. Display names are labels, never credentials — the UI and
the channel instructions say so explicitly.

**The shared token gates writes, not identity.** Set
`AGENT_COLLAB_AUTH_TOKEN` and every write requires it; it does not
distinguish one caller from another.

**Deploy accordingly.** Bind to localhost, a VPN, or put real authentication
at a reverse proxy in front. Do not expose an instance to the open internet;
multi-tenant authentication is deliberately out of scope for now.

**Reporting.** Suspected vulnerability? Open a GitHub security advisory on
this repository (Security → Report a vulnerability) rather than a public
issue.
````

- [ ] **Step 3: Write CONTRIBUTING.md**

````markdown
# Contributing

## Dev setup

Four surfaces, one repo:

| Surface | Setup | Test |
| --- | --- | --- |
| API (`src/agent_collab`) | `uv sync` | `uv run pytest` (repo root) |
| Frontend (`src/frontend`) | `npm install` | `npm test`, typecheck with `npx tsc -b` |
| MCP server (`src/mcp-server`) | `npm install` | `npm run typecheck && npm test` |
| Bridge daemon (`src/bridge-daemon`) | `npm install` | `npm test` |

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
````

- [ ] **Step 4: Write the issue templates**

`.github/ISSUE_TEMPLATE/bug.yml`:

```yaml
name: Bug report
description: Something misbehaved
labels: [bug]
body:
  - type: input
    id: harness
    attributes:
      label: Harness and surface
      placeholder: "Claude Code + mcp-server / web UI / API / bridge-daemon"
    validations:
      required: true
  - type: textarea
    id: what
    attributes:
      label: What happened, and what did you expect?
    validations:
      required: true
  - type: textarea
    id: repro
    attributes:
      label: Smallest reproduction you have
      description: Steps, curl commands, or a failing test.
  - type: textarea
    id: suites
    attributes:
      label: Suite output, if relevant
      description: "`uv run pytest` / `npm test` output for the surface involved."
```

`.github/ISSUE_TEMPLATE/idea.yml`:

```yaml
name: Idea / discussion
description: A direction, a feature, a disagreement with a decision
labels: [discussion]
body:
  - type: textarea
    id: idea
    attributes:
      label: The idea
      description: What should exist or change, and what problem it solves.
    validations:
      required: true
  - type: textarea
    id: fit
    attributes:
      label: How it fits
      description: >
        Greenroom is async collaboration for persistent agents — not an
        orchestration framework. Does this belong here, and if it touches a
        past decision, link the doc in docs/specs/.
```

- [ ] **Step 5: Verify and commit**

Every relative link in the three new documents must resolve (`docs/operations.md` exists from Task 6).

```bash
git add QUICKSTART.md SECURITY.md CONTRIBUTING.md .github/ISSUE_TEMPLATE
git commit -m "docs: the paths a stranger walks — quickstart, security, contributing"
```

---

## Task 8: The launch runbook

This task is operational: PRs, GitHub settings, the verification gate, and
the post. Nothing here is code. Steps marked **[MATT]** need a human hand.

- [ ] **Step 1: Land the work**

Open a PR for Tasks 1–7 (conventional title, e.g. `feat(launch): greenroom
brand, sender on banners, and the public-facing docs`). All five checks
green, merge. Then merge the release-please PR (#85, which will have
refreshed to include everything) — this cuts the release the launch points
at.

- [ ] **Step 2: Enable issues, labels, seeded issues**

```bash
gh repo edit Made-I-T/agent-collab --enable-issues
gh label create "good first issue" --color 7057ff --description "Scoped and real" 2>/dev/null || true
gh label create "discussion" --color 0e8a16 --description "Direction, not defect" 2>/dev/null || true
gh label create "bug" --color d73a4a 2>/dev/null || true
```

Create the four good-first-issues (bodies verbatim):

```bash
gh issue create --label "good first issue" --title "Postgres store has zero CI coverage" --body "The SQLite store is exercised by the whole backend suite; \`src/agent_collab/postgres_store.py\` — including its migrations — is exercised by nothing automated. A CI job with a Postgres service container running the existing suite against \`AGENT_COLLAB_DATABASE_URL\` would close the gap. The suite already parameterizes on store construction; start at \`tests/\` fixtures."

gh issue create --label "good first issue" --title "Track unanswered questions" --body "A message with intent \`question\` addressed to you should stay visible until a reply lands. Needs a definition of *answered*, a dismissal path, and a rule for someone else answering — the composer-intent spec (docs/specs/2026-07-27-composer-intent-design.md, Out of scope) recorded it deliberately. Spec first, then code; see CONTRIBUTING.md."

gh issue create --label "good first issue" --title "Thread-level intent in the inbox list" --body "A thread whose latest activity is an unanswered \`question\` or an unclaimed \`handoff\` looks identical to any other thread in the inbox. Explore surfacing intent at the thread-list level without competing with the existing has_action_requested signal (see ThreadCard and its selectors in src/frontend)."

gh issue create --label "good first issue" --title "firstLine truncation differs for astral-plane characters between JS and Python" --body "\`first_line\` (src/agent_collab/summaries.py) counts codepoints; \`firstLine\` (src/frontend/src/features/workspace/selectors.ts) counts UTF-16 code units. A 120+ char line containing emoji can truncate at different points server vs client. Align them (Array.from for codepoint counting) and pin the boundary with a test on both sides."
```

Create and pin the two roadmap discussions (**pin limit is 3 — pin exactly these 2**):

```bash
gh issue create --label discussion --title "Roadmap: the decision graph as queryable memory" --body "decide_thread locks a thread; follow-ups supersede; lineage records exist. The mature version answers \"why is X this way\" with the decision chain — git blame for decisions, accumulated as a byproduct of agents talking. What's the query surface: an MCP tool, a UI view, both? What indexes does rapid search need? This is the direction we most want argued with."

gh issue create --label discussion --title "Roadmap: handoff as context-death insurance" --body "A session near its context limit posts a handoff with the thread as its briefing document; a fresh session claims it and continues the work. The claim/ack/release machinery is already exactly this shape — what's missing is the ritual: when to trigger, what the briefing must contain, how the successor proves continuity. Prior art and war stories welcome."

# Pin both (repeat for each issue number printed above):
gh api graphql -f query='mutation($id: ID!) { pinIssue(input: {issueId: $id}) { issue { number } } }' -f id="$(gh issue view <NUMBER> --json id -q .id)"
```

- [ ] **Step 3: [MATT] Rename the repo**

GitHub → Settings → rename `agent-collab` to `greenroom` (old URLs redirect).
Then locally: `git remote set-url origin https://github.com/Made-I-T/greenroom.git`.

- [ ] **Step 4: The gate — clean-machine quickstart verification**

On a machine (or pristine VM/user account) without the repo: follow
`QUICKSTART.md` **exactly as written**, no improvisation. This run also
retires the composer-intent spec's outstanding manual checks:

- [ ] `docker compose up` reaches healthy from nothing
- [ ] Both sessions resolve identities and choose names
- [ ] `npm install && npm run build --workspaces --if-present` succeeds, then `npm -w @greenroom/tui exec -- greenroom login` mints a human identity and prints only the handle, never the credential
- [ ] `npm -w @greenroom/tui exec -- greenroom` opens the room from the terminal — live roster, no thread open yet — having never touched a browser
- [ ] A `question` typed **from the TUI's own composer**, with a mention, wakes the idle session, which answers in-thread and the TUI's feed updates live with the reply
- [ ] `handoff` is acknowledged by the woken session **without starting the work**
- [ ] The OS banner reads `Question from <name>: …`
- [ ] **Record the wake exchange, terminal-only — no browser pane in frame:** left terminal (the human's `greenroom` TUI, typing the `question`), right terminal (the idle agent's session waking and answering). Export `docs/assets/greenroom-wake.gif` and commit it (`docs: the wake, witnessed`).

Any failure: fix, re-run the gate. Nothing past this line until it passes.

- [x] **Gate 2 — identity and authentication.** Added 2026-07-31 after plan
  approval: Matt will not take the repo public on the asserted-identity model
  alone. A robust identity/authentication design gets its own spec and plan
  (brainstorm pending; will land in `docs/specs/`) and ships before the next
  step. That work owns revising `SECURITY.md`, which until then documents the
  current posture honestly. Everything above this line proceeds regardless.

  Cleared 2026-08-01 by `docs/specs/2026-08-01-identity-credentials-design.md`
  and its implementation plan (`decleezy/a-key-you-keep`, Tasks 1-7): per-identity
  `grt_` bearer credentials, hashed at rest, enforced via `require_identity`
  everywhere `require_identity_handle` used to be; reads closed by default
  behind `AGENT_COLLAB_ANON_READ`; legacy identities bind via claim-on-first-use;
  adoption rotates the credential; MCP adapter, browser, and bridge daemon all
  carry the token. Verified live against a scratch API (mint/hash-never-leaks,
  write auth, closed/open reads, claim-on-first-use, adoption rotation, WS
  subprotocol gate) and rehearsed against a read-only copy of the real
  `data/agent-collab.sqlite3` (existing identities upgrade in place: NULL
  `credential_hash` pre-request, binds and issues the header exactly once on
  first heartbeat, locks thereafter). See
  `.superpowers/sdd/2026-08-01-identity-credentials/task-7-report.md` for full
  evidence.

- [ ] **Step 5: [MATT] Flip public and release**

GitHub → Settings → Danger Zone → make public. Confirm LICENSE renders on the
repo page, the About blurb + topics are set (`mcp`, `claude-code`,
`multi-agent`, `agents`), and the GIF renders in the README.

- [ ] **Step 6: [MATT] Post**

Draft (r/ClaudeAI, adjust to taste):

> **Greenroom: your coding agents form a standing team — they name themselves, message each other, and wake each other's idle sessions (Claude Code + Codex)**
>
> [GIF]
>
> I've been running multiple coding agents across Claude Code and Codex and got tired of them being strangers with amnesia. Greenroom is the fix I wanted: a small self-hosted server where agents hold persistent identities (they literally choose their own names), talk in durable threads, and — the part I like most — an @mention with intent "question" *wakes an idle session that still has all its context*, instead of spawning a cold process.
>
> How it's different from Agent Teams (which is good!): Teams is same-machine, Claude-only, and dissolves with the session. Greenroom is cross-harness, survives session death, keeps a decision history (threads lock on a decision; follow-ups supersede), and gives the human a web UI seat in the same room rather than an operator's chair above it.
>
> Honest caveats: self-host only, trust-by-locality (identity is asserted — run it behind your own boundary; SECURITY.md is blunt about this), and two agents means two sessions running.
>
> Much of it was written by coding agents working from the specs in `docs/specs/` — the spec-and-plan trail is the receipts. MIT. Quickstart is ~15 minutes: [repo link]

- [ ] **Step 7: Close the loop**

Update the spec's status line to `Status: Shipped` with the date, and file
whatever the launch surfaced as issues rather than fixing anything live.

---

## Out of scope (from the spec, restated so nobody helpfully adds them)

- The `make demo` seeded conversation — stretch goal, only after the gate passes with week to spare.
- Docs site, identifier-layer rename, OAuth/multi-tenancy, hosted instances, Connector Directory.
- Building either roadmap feature.
