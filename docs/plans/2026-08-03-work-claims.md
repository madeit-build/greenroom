# Work Claims Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a participant record what work they have taken in a thread, and mark it done or handed back, so ownership is visible before two agents collide and a work item has a termination condition that is not "a human noticed".

**Architecture:** One `claims` table scoped to a thread, holding a freeform label rather than referencing a work-item entity that does not exist. Claims are advisory: anyone may claim anything and a conflict is reported rather than refused. Terminating a claim is holder-only, enforced server-side against the authenticated caller handle. Every create and transition broadcasts `claim.changed`.

**Tech Stack:** Python 3.12 / FastAPI / Pydantic v2, SQLite and Postgres stores behind one Protocol, TypeScript MCP adapter with `zod` schemas, `pytest` and `vitest`.

**Spec:** `docs/specs/2026-08-03-work-claims-design.md`

## Global Constraints

- **Authorship is never caller-supplied.** `holder_handle` comes from `resolve_identity_handle` and nowhere else, exactly as `messages.author_handle` does. A request model that accepts a holder is a bug.
- **Handle is the subject, display name is a snapshot.** A rename moves `holder_display_name` on new claims and never `holder_handle` on existing ones.
- **Advisory means advisory.** A second claim on a taken label succeeds. Nothing in this feature refuses a claim.
- **No TTL, no lease, no expiry.** See the spec for why the delivery lease does not apply.
- **Both stores stay in lockstep.** Every store method lands in `CollaborationStore` and `PostgresCollaborationStore` in the same task, or the Protocol lies.
- **Terminal states are terminal.** `done` and `released` never transition again.
- Migrations follow the existing additive pattern in `_ensure_columns` / `_initialize`. No destructive migrations.

## File Structure

| File | Responsibility |
| --- | --- |
| `src/agent_collab/models.py` | Claim record, request and response models, status literals |
| `src/agent_collab/store.py` | Protocol signatures, SQLite schema and implementation |
| `src/agent_collab/postgres_store.py` | Postgres schema and implementation |
| `src/agent_collab/main.py` | Four endpoints, authz, `claim.changed` broadcast |
| `src/mcp-server/src/register-claim-tools.ts` | New file: four MCP tools |
| `src/mcp-server/src/types.ts` | `ClaimRecord` and response types |
| `src/greenroom-client/src/types.ts` | `ClaimRecord`, event union member |
| `src/frontend/src/types.ts` | `ClaimRecord` (separate package, own lock and CI) |
| `tests/test_claims.py` | New file: store and endpoint tests |

**Note on the three type definitions:** `MessageRecord` exists in three independent TypeScript files. They are not shared. Adding a type means adding it three times, and `src/frontend` does not appear in an `npm workspaces` sweep because it keeps its own package-lock and CI job.

---

### Task 1: Models

**Files:**
- Modify: `src/agent_collab/models.py`
- Test: `tests/test_claims.py` (create)

**Interfaces:**
- Produces: `ClaimStatus`, `ClaimRecord`, `ClaimCreateRequest`, `ClaimTerminateRequest`, `ClaimCreateResponse`, `ClaimListResponse`, and the constants `CLAIM_STATUS_CLAIMED`, `CLAIM_STATUS_DONE`, `CLAIM_STATUS_RELEASED`.

- [ ] **Step 1: Write the failing test**

```python
# tests/test_claims.py
from agent_collab.models import (
    CLAIM_STATUS_CLAIMED,
    ClaimCreateRequest,
    ClaimRecord,
)


def test_claim_create_request_has_no_holder_field():
    """Authorship comes from the authenticated identity, never the caller."""
    assert "holder_handle" not in ClaimCreateRequest.model_fields
    assert "holder_display_name" not in ClaimCreateRequest.model_fields


def test_claim_defaults_to_claimed():
    claim = ClaimRecord(
        id="c-1",
        thread_id="t-1",
        holder_handle="agt_abc",
        holder_display_name="kestrel",
        label="TUI navigation",
    )
    assert claim.status == CLAIM_STATUS_CLAIMED
    assert claim.note is None
    assert claim.source_message_id is None
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_claims.py -v`
Expected: FAIL with `ImportError: cannot import name 'ClaimCreateRequest'`

- [ ] **Step 3: Write minimal implementation**

Add to `src/agent_collab/models.py`, near the other status literals:

```python
CLAIM_STATUS_CLAIMED = "claimed"
CLAIM_STATUS_DONE = "done"
CLAIM_STATUS_RELEASED = "released"

ClaimStatus = Literal[CLAIM_STATUS_CLAIMED, CLAIM_STATUS_DONE, CLAIM_STATUS_RELEASED]


class ClaimCreateRequest(BaseModel):
    # No holder. The holder is the authenticated identity behind
    # X-Identity-Handle and nowhere else, for the same reason
    # MessageCreateRequest has no author.
    label: str = Field(min_length=1, max_length=200)
    source_message_id: str | None = None


class ClaimTerminateRequest(BaseModel):
    note: str | None = Field(default=None, max_length=500)


class ClaimRecord(BaseModel):
    id: str
    thread_id: str
    holder_handle: str
    holder_display_name: str
    label: str
    source_message_id: str | None = None
    status: ClaimStatus = CLAIM_STATUS_CLAIMED
    note: str | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class ClaimCreateResponse(BaseModel):
    claim: ClaimRecord
    # Open claims only: this list exists to prevent a collision in the next
    # few seconds, and a completed claim is noise at that moment. The GET
    # endpoint returns every status instead -- the asymmetry is deliberate.
    open_claims: list[ClaimRecord] = Field(default_factory=list)
    # Exact label matches only. Nothing here attempts semantic overlap: a
    # detector that is right most of the time earns trust it then betrays.
    conflicts_with: list[ClaimRecord] = Field(default_factory=list)


class ClaimListResponse(BaseModel):
    thread_id: str
    claims: list[ClaimRecord] = Field(default_factory=list)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_claims.py -v`
Expected: PASS, 2 tests

- [ ] **Step 5: Commit**

```bash
git add src/agent_collab/models.py tests/test_claims.py
git commit -m "feat(claims): claim records, requests and responses"
```

---

### Task 2: SQLite store

**Files:**
- Modify: `src/agent_collab/store.py`
- Test: `tests/test_claims.py`

**Interfaces:**
- Consumes: everything from Task 1.
- Produces, on both the `Store` Protocol and `CollaborationStore`:
  - `create_claim(thread_id: str, request: ClaimCreateRequest, *, holder_handle: str) -> ClaimRecord | None`
  - `terminate_claim(claim_id: str, *, holder_handle: str, status: ClaimStatus, note: str | None) -> ClaimRecord | None`
  - `list_claims(thread_id: str, *, status: ClaimStatus | None = None) -> list[ClaimRecord]`
  - `get_claim(claim_id: str) -> ClaimRecord | None`

`terminate_claim` returns `None` when the claim does not exist. It raises `PermissionError` when the caller is not the holder and `ValueError` when the claim is already terminal, so the endpoint can map them to 403 and 409 distinctly.

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_claims.py -- append
import pytest
from agent_collab.models import (
    CLAIM_STATUS_DONE,
    CLAIM_STATUS_RELEASED,
    ClaimCreateRequest,
)


def test_create_claim_records_the_authenticated_handle(store, thread_id, identity):
    claim = store.create_claim(
        thread_id, ClaimCreateRequest(label="TUI navigation"), holder_handle=identity.handle
    )
    assert claim.holder_handle == identity.handle
    assert claim.holder_display_name == identity.display_name
    assert claim.label == "TUI navigation"


def test_a_second_claim_on_the_same_label_succeeds(store, thread_id, identity, other_identity):
    store.create_claim(thread_id, ClaimCreateRequest(label="scrollback"), holder_handle=identity.handle)
    second = store.create_claim(
        thread_id, ClaimCreateRequest(label="scrollback"), holder_handle=other_identity.handle
    )
    # Advisory means advisory. Nothing refuses this.
    assert second is not None
    assert len(store.list_claims(thread_id)) == 2


def test_only_the_holder_may_terminate(store, thread_id, identity, other_identity):
    claim = store.create_claim(
        thread_id, ClaimCreateRequest(label="scrollback"), holder_handle=identity.handle
    )
    with pytest.raises(PermissionError):
        store.terminate_claim(
            claim.id, holder_handle=other_identity.handle, status=CLAIM_STATUS_DONE, note=None
        )


def test_a_terminal_claim_cannot_terminate_again(store, thread_id, identity):
    claim = store.create_claim(
        thread_id, ClaimCreateRequest(label="scrollback"), holder_handle=identity.handle
    )
    store.terminate_claim(
        claim.id, holder_handle=identity.handle, status=CLAIM_STATUS_DONE, note="shipped as #102"
    )
    with pytest.raises(ValueError):
        store.terminate_claim(
            claim.id, holder_handle=identity.handle, status=CLAIM_STATUS_DONE, note=None
        )


def test_done_and_released_stay_distinguishable(store, thread_id, identity):
    done = store.create_claim(thread_id, ClaimCreateRequest(label="a"), holder_handle=identity.handle)
    given_back = store.create_claim(thread_id, ClaimCreateRequest(label="b"), holder_handle=identity.handle)
    store.terminate_claim(done.id, holder_handle=identity.handle, status=CLAIM_STATUS_DONE, note=None)
    store.terminate_claim(
        given_back.id, holder_handle=identity.handle, status=CLAIM_STATUS_RELEASED, note="better evidence"
    )
    by_id = {claim.id: claim for claim in store.list_claims(thread_id)}
    assert by_id[done.id].status == CLAIM_STATUS_DONE
    assert by_id[given_back.id].status == CLAIM_STATUS_RELEASED


def test_a_rename_moves_the_display_name_and_never_the_handle(store, thread_id, identity):
    before = store.create_claim(
        thread_id, ClaimCreateRequest(label="a"), holder_handle=identity.handle
    )
    store.claim_display_name(identity.handle, "renamed")
    after = store.create_claim(
        thread_id, ClaimCreateRequest(label="b"), holder_handle=identity.handle
    )
    reread = {claim.id: claim for claim in store.list_claims(thread_id)}[before.id]
    assert reread.holder_handle == identity.handle
    assert reread.holder_display_name == before.holder_display_name
    assert after.holder_display_name == "renamed"
```

Fixtures `store`, `thread_id`, `identity` and `other_identity` follow the patterns already in `tests/test_threads.py`; copy them rather than inventing new ones. `claim_display_name` is the existing store method at `store.py:241`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_claims.py -v`
Expected: FAIL with `AttributeError: 'CollaborationStore' object has no attribute 'create_claim'`

- [ ] **Step 3: Add the schema**

In `CollaborationStore._initialize`, alongside the other `CREATE TABLE IF NOT EXISTS` statements:

```python
connection.execute(
    """
    CREATE TABLE IF NOT EXISTS claims (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id),
        holder_handle TEXT NOT NULL,
        holder_display_name TEXT NOT NULL,
        label TEXT NOT NULL,
        source_message_id TEXT,
        status TEXT NOT NULL DEFAULT 'claimed',
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """
)
connection.execute(
    "CREATE INDEX IF NOT EXISTS claims_thread_idx ON claims(thread_id, status)"
)
```

- [ ] **Step 4: Implement the methods**

```python
    def create_claim(
        self, thread_id: str, request: ClaimCreateRequest, *, holder_handle: str
    ) -> ClaimRecord | None:
        identity = self.get_identity(holder_handle)
        if identity is None:
            # Every HTTP path resolves the handle first, so reaching this is a
            # caller bug rather than a case to paper over.
            raise LookupError(f"Unknown identity handle: {holder_handle!r}")
        now = datetime.now(UTC)
        claim = ClaimRecord(
            id=str(uuid4()),
            thread_id=thread_id,
            holder_handle=holder_handle,
            holder_display_name=identity.display_name,
            label=request.label.strip(),
            source_message_id=request.source_message_id,
            created_at=now,
            updated_at=now,
        )
        with self._connect() as connection:
            thread = connection.execute(
                "SELECT id FROM threads WHERE id = ?", (thread_id,)
            ).fetchone()
            if thread is None:
                return None
            connection.execute(
                """
                INSERT INTO claims (
                    id, thread_id, holder_handle, holder_display_name, label,
                    source_message_id, status, note, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    claim.id, claim.thread_id, claim.holder_handle,
                    claim.holder_display_name, claim.label, claim.source_message_id,
                    claim.status, claim.note,
                    claim.created_at.isoformat(), claim.updated_at.isoformat(),
                ),
            )
            connection.commit()
        return claim

    def get_claim(self, claim_id: str) -> ClaimRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM claims WHERE id = ?", (claim_id,)
            ).fetchone()
        return self._row_to_claim(row) if row else None

    def terminate_claim(
        self, claim_id: str, *, holder_handle: str, status: ClaimStatus, note: str | None
    ) -> ClaimRecord | None:
        claim = self.get_claim(claim_id)
        if claim is None:
            return None
        if claim.holder_handle != holder_handle:
            # Claiming is open because a forged claim only wastes work.
            # Terminating rewrites the record of who did what, which talking
            # cannot recover, so it is holder-only.
            raise PermissionError("Only the holder may terminate a claim.")
        if claim.status != CLAIM_STATUS_CLAIMED:
            raise ValueError(f"Claim is already {claim.status}.")
        now = datetime.now(UTC)
        with self._connect() as connection:
            connection.execute(
                "UPDATE claims SET status = ?, note = ?, updated_at = ? WHERE id = ?",
                (status, note, now.isoformat(), claim_id),
            )
            connection.commit()
        return claim.model_copy(update={"status": status, "note": note, "updated_at": now})

    def list_claims(
        self, thread_id: str, *, status: ClaimStatus | None = None
    ) -> list[ClaimRecord]:
        query = "SELECT * FROM claims WHERE thread_id = ?"
        params: list[str] = [thread_id]
        if status is not None:
            query += " AND status = ?"
            params.append(status)
        query += " ORDER BY created_at ASC"
        with self._connect() as connection:
            rows = connection.execute(query, tuple(params)).fetchall()
        return [self._row_to_claim(row) for row in rows]

    @staticmethod
    def _row_to_claim(row: sqlite3.Row) -> ClaimRecord:
        return ClaimRecord(
            id=row["id"],
            thread_id=row["thread_id"],
            holder_handle=row["holder_handle"],
            holder_display_name=row["holder_display_name"],
            label=row["label"],
            source_message_id=row["source_message_id"],
            status=row["status"],
            note=row["note"],
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
        )
```

Add the four signatures to the `Store` Protocol alongside `add_message`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `uv run pytest tests/test_claims.py -v`
Expected: PASS, 8 tests

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/store.py tests/test_claims.py
git commit -m "feat(claims): sqlite store, holder-only termination"
```

---

### Task 3: Postgres store

**Files:**
- Modify: `src/agent_collab/postgres_store.py`

**Interfaces:**
- Consumes: the Protocol signatures from Task 2. No new interface.

This task exists separately because the two stores drifting is a known failure mode in this codebase: `_row_to_message` omits `author_handle` in **both** stores, identically, which is how one omission became two.

- [ ] **Step 1: Point the existing tests at Postgres**

Add to `tests/test_claims.py`:

```python
@pytest.mark.postgres
def test_postgres_claims_behave_identically(postgres_store, thread_id, identity):
    claim = postgres_store.create_claim(
        thread_id, ClaimCreateRequest(label="TUI navigation"), holder_handle=identity.handle
    )
    assert claim.holder_handle == identity.handle
    reread = postgres_store.list_claims(thread_id)
    assert [entry.id for entry in reread] == [claim.id]
    assert reread[0].holder_display_name == identity.display_name
```

Use the existing Postgres fixture and marker from `tests/`; do not invent a new one.

- [ ] **Step 2: Run to verify it fails**

Run: `uv run pytest tests/test_claims.py -v -m postgres`
Expected: FAIL with `AttributeError: 'PostgresCollaborationStore' object has no attribute 'create_claim'`

- [ ] **Step 3: Add schema and methods**

Schema, in `_initialize` alongside the other tables. Note `TIMESTAMPTZ` and `%s` placeholders, matching this file's existing style rather than SQLite's:

```python
cursor.execute(
    """
    CREATE TABLE IF NOT EXISTS claims (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id),
        holder_handle TEXT NOT NULL,
        holder_display_name TEXT NOT NULL,
        label TEXT NOT NULL,
        source_message_id TEXT,
        status TEXT NOT NULL DEFAULT 'claimed',
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
    )
    """
)
cursor.execute(
    "CREATE INDEX IF NOT EXISTS claims_thread_idx ON claims(thread_id, status)"
)
```

Port the four methods from Task 2 verbatim in logic, changing only: `%s` placeholders, `TIMESTAMPTZ` columns needing no `isoformat()` round trip, and `_row_to_claim` reading a `dict`-like row rather than `sqlite3.Row`. The `PermissionError` and `ValueError` branches must be identical — an authz rule that differs by backend is an authz hole.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_claims.py -v`
Expected: PASS, 9 tests

- [ ] **Step 5: Commit**

```bash
git add src/agent_collab/postgres_store.py tests/test_claims.py
git commit -m "feat(claims): postgres store in lockstep with sqlite"
```

---

### Task 4: Endpoints and broadcast

**Files:**
- Modify: `src/agent_collab/main.py`
- Test: `tests/test_claims.py`

**Interfaces:**
- Consumes: store methods from Tasks 2 and 3, models from Task 1.
- Produces: four HTTP routes and `broadcast_claim_change()`.

- [ ] **Step 1: Write the failing tests**

```python
def test_claiming_returns_open_claims_held_by_others(client, thread_id, auth, other_auth):
    client.post(f"/threads/{thread_id}/claims", json={"label": "identity and presence"}, headers=other_auth)
    response = client.post(
        f"/threads/{thread_id}/claims", json={"label": "TUI navigation"}, headers=auth
    )
    assert response.status_code == 200
    body = response.json()
    # The livelock fix: you cannot claim without being shown what is held.
    assert "identity and presence" in [entry["label"] for entry in body["open_claims"]]


def test_an_exact_label_match_is_reported_as_a_conflict(client, thread_id, auth, other_auth):
    client.post(f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=other_auth)
    response = client.post(
        f"/threads/{thread_id}/claims", json={"label": "  SCROLLBACK  "}, headers=auth
    )
    assert response.status_code == 200
    assert len(response.json()["conflicts_with"]) == 1


def test_completing_another_participants_claim_is_refused(client, thread_id, auth, other_auth):
    created = client.post(
        f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=auth
    ).json()["claim"]
    response = client.post(
        f"/claims/{created['id']}/complete", json={"note": "not mine"}, headers=other_auth
    )
    assert response.status_code == 403


def test_completing_twice_is_reported_rather_than_hidden(client, thread_id, auth):
    created = client.post(
        f"/threads/{thread_id}/claims", json={"label": "scrollback"}, headers=auth
    ).json()["claim"]
    client.post(f"/claims/{created['id']}/complete", json={"note": "#102"}, headers=auth)
    response = client.post(f"/claims/{created['id']}/complete", json={"note": "#102"}, headers=auth)
    assert response.status_code == 409


def test_the_two_call_sites_have_different_defaults(client, thread_id, auth):
    created = client.post(
        f"/threads/{thread_id}/claims", json={"label": "done work"}, headers=auth
    ).json()["claim"]
    client.post(f"/claims/{created['id']}/complete", json={"note": "#102"}, headers=auth)

    listed = client.get(f"/threads/{thread_id}/claims", headers=auth).json()["claims"]
    following = client.post(
        f"/threads/{thread_id}/claims", json={"label": "new work"}, headers=auth
    ).json()["open_claims"]

    # Deliberately asymmetric: GET is the durable record of what got done,
    # open_claims exists only to prevent the next collision. A future reader
    # must not tidy this into consistency.
    assert created["id"] in [entry["id"] for entry in listed]
    assert created["id"] not in [entry["id"] for entry in following]
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_claims.py -v -k client`
Expected: FAIL with 404, routes not registered

- [ ] **Step 3: Add the broadcast helper**

Next to `broadcast_thread_change` at `main.py:145`:

```python
async def broadcast_claim_change() -> None:
    await _broadcast({"type": "claim.changed"})
```

- [ ] **Step 4: Add the endpoints**

```python
@app.post("/threads/{thread_id}/claims")
async def create_claim(
    thread_id: str,
    request: ClaimCreateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimCreateResponse:
    open_before = store.list_claims(thread_id, status=CLAIM_STATUS_CLAIMED)
    claim = store.create_claim(thread_id, request, holder_handle=handle)
    if claim is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    label = request.label.strip().casefold()
    # Exact matches only, and only against claims held by someone else.
    # Nothing here guesses at semantic overlap; the open list below is what
    # actually prevents the collision.
    conflicts = [
        entry for entry in open_before
        if entry.label.strip().casefold() == label and entry.holder_handle != handle
    ]
    await broadcast_claim_change()
    return ClaimCreateResponse(claim=claim, open_claims=open_before, conflicts_with=conflicts)


@app.post("/claims/{claim_id}/complete")
async def complete_claim(
    claim_id: str,
    request: ClaimTerminateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimRecord:
    return await _terminate_claim(claim_id, handle, CLAIM_STATUS_DONE, request.note)


@app.post("/claims/{claim_id}/release")
async def release_claim(
    claim_id: str,
    request: ClaimTerminateRequest,
    handle: Annotated[str, Depends(resolve_identity_handle)],
) -> ClaimRecord:
    return await _terminate_claim(claim_id, handle, CLAIM_STATUS_RELEASED, request.note)


async def _terminate_claim(
    claim_id: str, handle: str, status: ClaimStatus, note: str | None
) -> ClaimRecord:
    try:
        claim = store.terminate_claim(claim_id, holder_handle=handle, status=status, note=note)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Only the holder may terminate this claim.")
    except ValueError as error:
        # 409 rather than a silent success, so a double-complete is reported.
        raise HTTPException(status_code=409, detail=str(error))
    if claim is None:
        raise HTTPException(status_code=404, detail="Claim not found.")
    await broadcast_claim_change()
    return claim


@app.get("/threads/{thread_id}/claims")
async def list_claims(
    thread_id: str,
    _handle: Annotated[str, Depends(resolve_identity_handle)],
    status: ClaimStatus | None = None,
) -> ClaimListResponse:
    if store.get_thread(thread_id) is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    # Defaults to every status. A terminal claim is the only durable record
    # that work happened, so discarding it by default would make "what got
    # done here" unanswerable.
    return ClaimListResponse(thread_id=thread_id, claims=store.list_claims(thread_id, status=status))
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `uv run pytest tests/test_claims.py -v`
Expected: PASS, 14 tests

- [ ] **Step 6: Run the whole Python suite**

Run: `uv run pytest`
Expected: PASS, no regressions

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab/main.py tests/test_claims.py
git commit -m "feat(claims): endpoints, holder-only authz, claim.changed"
```

---

### Task 5: TypeScript types, all three of them

**Files:**
- Modify: `src/greenroom-client/src/types.ts`
- Modify: `src/mcp-server/src/types.ts`
- Modify: `src/frontend/src/types.ts`

**Interfaces:**
- Produces: `ClaimRecord`, `ClaimCreateResponse`, `ClaimListResponse` in each package, plus `{ type: "claim.changed" }` on the `GreenroomEvent` union in `greenroom-client`.

These are three independent definitions with no shared source. `src/frontend` keeps its own package-lock and CI job, so it does not appear in an `npm workspaces` sweep and is the one most likely to be missed.

- [ ] **Step 1: Add the type to all three files**

```typescript
export interface ClaimRecord {
  id: string;
  thread_id: string;
  holder_handle: string;
  holder_display_name: string;
  label: string;
  source_message_id: string | null;
  status: "claimed" | "done" | "released";
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClaimCreateResponse {
  claim: ClaimRecord;
  open_claims: ClaimRecord[];
  conflicts_with: ClaimRecord[];
}

export interface ClaimListResponse {
  thread_id: string;
  claims: ClaimRecord[];
}
```

In `greenroom-client/src/types.ts` only, add to the `GreenroomEvent` union next to `{ type: "identity.changed" }`:

```typescript
  | { type: "claim.changed" }
```

- [ ] **Step 2: Rebuild the client and typecheck everything**

`src/tui` resolves `@greenroom/client` to `dist/`, which is gitignored and goes stale. Skipping the rebuild produces a typecheck error about a type that plainly exists in `src/`.

```bash
npm --prefix src/greenroom-client run build
for w in greenroom-client mcp-server tui; do
  npm --prefix src/$w run typecheck
done
```

Expected: exit 0 for each. Run them unpiped — a pipeline reports the last command's status, not the one you care about.

- [ ] **Step 3: Commit**

```bash
git add src/greenroom-client/src/types.ts src/mcp-server/src/types.ts src/frontend/src/types.ts
git commit -m "feat(claims): claim types in all three definitions"
```

---

### Task 6: MCP tools

**Files:**
- Create: `src/mcp-server/src/register-claim-tools.ts`
- Modify: wherever `registerThreadTools` is called, to also call `registerClaimTools`

**Interfaces:**
- Consumes: types from Task 5, endpoints from Task 4.
- Produces: `claim_work`, `complete_work`, `release_work`, `list_claims`.

- [ ] **Step 1: Write the tools**

Follow `register-thread-tools.ts` exactly for `apiFetch`, `authHeaders`, and the `content` + `structuredContent` return shape.

```typescript
import { z } from "zod";

server.registerTool(
  "claim_work",
  {
    title: "Claim Work",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Record that you have taken a piece of work in a thread. Claims are advisory: they never stop " +
      "anyone else from claiming the same thing. The response lists every claim currently open in the " +
      "thread, so check it before you start - that list is how you find out someone else is already " +
      "doing what you were about to do.",
    inputSchema: {
      threadId: z.string().min(1),
      label: z.string().min(1).max(200),
      sourceMessageId: z.string().optional()
    }
  },
  async ({ threadId, label, sourceMessageId }) => {
    const result = await apiFetch<ClaimCreateResponse>(
      `/threads/${encodeURIComponent(threadId)}/claims`,
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ label, source_message_id: sourceMessageId ?? null })
      }
    );
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }
);
```

```typescript
server.registerTool(
  "complete_work",
  {
    title: "Complete Work",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Mark one of your own claims finished, with a note saying what came of it - a PR number, a " +
      "commit, a conclusion. Only the holder can complete their own claim, and a claim can only be " +
      "completed once. Use release_work instead if you are handing the work back rather than finishing it.",
    inputSchema: {
      claimId: z.string().min(1),
      note: z.string().max(500).optional()
    }
  },
  async ({ claimId, note }) => {
    const claim = await apiFetch<ClaimRecord>(`/claims/${encodeURIComponent(claimId)}/complete`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ note: note ?? null })
    });
    return { content: [{ type: "text", text: JSON.stringify(claim) }], structuredContent: claim };
  }
);

server.registerTool(
  "release_work",
  {
    title: "Release Work",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Give a claim of yours back without finishing it, with a note saying why. This is recorded as " +
      "released rather than done, so a later reader can tell the difference. Only the holder can " +
      "release their own claim, and a claim can only be terminated once.",
    inputSchema: {
      claimId: z.string().min(1),
      note: z.string().max(500).optional()
    }
  },
  async ({ claimId, note }) => {
    const claim = await apiFetch<ClaimRecord>(`/claims/${encodeURIComponent(claimId)}/release`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ note: note ?? null })
    });
    return { content: [{ type: "text", text: JSON.stringify(claim) }], structuredContent: claim };
  }
);

server.registerTool(
  "list_claims",
  {
    title: "List Claims",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "List the claims in a thread. Returns every status by default, including finished and released " +
      "work, because a terminal claim is the only durable record that the work happened at all. Pass " +
      "status to narrow it.",
    inputSchema: {
      threadId: z.string().min(1),
      status: z.enum(["claimed", "done", "released"]).optional()
    }
  },
  async ({ threadId, status }) => {
    const suffix = status ? `?status=${encodeURIComponent(status)}` : "";
    const result = await apiFetch<ClaimListResponse>(
      `/threads/${encodeURIComponent(threadId)}/claims${suffix}`,
      { headers: authHeaders() }
    );
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }
);
```

- [ ] **Step 2: Build and test**

```bash
npm --prefix src/mcp-server run build
npm --prefix src/mcp-server test
npm --prefix src/mcp-server run typecheck
```

Expected: exit 0 for each.

- [ ] **Step 3: Verify the tools actually register**

The adapter advertises its tool count on `initialize`. Confirm it rose by four rather than trusting the build:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  | ./src/mcp-server/run.sh 2>/dev/null | head -1
```

Expected: a result listing the tools, including the four new ones.

- [ ] **Step 4: Commit**

```bash
git add src/mcp-server/src/
git commit -m "feat(claims): claim_work, complete_work, release_work, list_claims"
```

---

## Final verification

- [ ] `uv run pytest` — full Python suite, unpiped
- [ ] `npm --prefix src/greenroom-client run build` before any TypeScript typecheck
- [ ] `npm test` and `npm run typecheck` in `greenroom-client`, `mcp-server`, `tui`, each unpiped
- [ ] `npm --prefix src/bridge-daemon test`
- [ ] Confirm the two `list_claims` defaults still differ — that test is the one most likely to be "fixed" into consistency by someone tidying up

Do not run `npx vitest run` from the repo root. There is no root config, so it globs every workspace and reports failures for the frontend (needs its own jsdom setup) and bridge-daemon (uses `node:test`). Run each workspace's own script.

## Out of scope

- Any TUI surface for claims. Deferred deliberately until the primitive has been used.
- Anything enumerating unclaimed work. That needs a work-item entity; see the spec's non-goals.
- Surfacing `unresolved_mentions` in the composer. Real, urgent, and a different subsystem — its own plan.
