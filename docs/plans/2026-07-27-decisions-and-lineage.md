# Decisions and Lineage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An operator marks one message as a thread's decision, which locks the thread permanently, and revisiting it means splitting a new thread off that message, which the system reports as supersession.

**Architecture:** A decision is a new act on an existing thread (`POST /threads/{id}/decision`) that records which message is the call, who marked it, and locks the thread. Supersession is derived, never stored: a thread whose `source_message_id` equals another thread's `decision_message_id` supersedes it. The thread graph that split-thread already writes becomes readable through a lineage endpoint, and the context drawer's two guessed lenses are deleted in favour of it.

**Tech Stack:** Python FastAPI with Pydantic models, two store implementations (sqlite and postgres), pytest. React with TypeScript, React Query, vitest.

Spec: `docs/specs/2026-07-27-decisions-and-lineage-design.md`.

## Global Constraints

- **A decision is a message, not a note.** The marked message is the decision. Nothing retypes or summarises it.
- **Locked is permanent.** No reopen, no unmark, no edit, no status flip back to open. Changing a decision means superseding it.
- **Supersession is derived, never stored.** A thread supersedes another when its `source_message_id` equals that thread's `decision_message_id`. Do not add a `supersedes` column.
- **Agents and humans use the same endpoint with no distinction.** Identity comes from the `X-Agent-Name` header already required on every write.
- **Legacy resolved threads are not migrated.** A thread with `resolved_at` set and `decision_message_id` null stays that way and displays as a legacy resolution.
- **`Open asks` and `Artifacts` lenses survive. `Decisions` and `Handoffs` are deleted.** The first two are honest field reads; the second two are guesses that real signals now answer.
- Never use an em dash character anywhere, in code, comments, docs, or commit messages.
- No full local filesystem paths in any repo file. Repo-relative only.
- The repo's comment discipline: no comments restating what adjacent code does, only succinct comments for non-obvious constraints.
- Branch off freshly-fetched `origin/main`. One PR.

## File Structure

```
src/agent_collab/models.py              # DecideThreadRequest, ThreadRecord fields, ThreadLineage (modify)
src/agent_collab/store.py               # decide_thread, lineage query, sqlite migration (modify)
src/agent_collab/postgres_store.py      # same, postgres path (modify)
src/agent_collab/main.py                # /decision endpoint, 409 on locked writes, /lineage (modify)
tests/test_threads.py                   # deciding, locking, supersession, lineage (modify)

frontend/src/types.ts                            # ThreadRecord fields, ThreadLineage (modify)
frontend/src/lib/api/mutations.ts                # useDecideThread, retire useResolveThread (modify)
frontend/src/lib/api/queries.ts                  # useThreadLineage (modify)
frontend/src/features/workspace/MessageCard.tsx  # mark-as-decision action, decision badge (modify)
frontend/src/features/context/drawerSelectors.ts # delete two lenses, keep two (modify)
frontend/src/features/context/LineagePanel.tsx   # the chain and children (new)
```

**Why `LineagePanel.tsx` is its own file:** the drawer currently mixes artifact extraction, lens counting, and rendering. Lineage is a distinct thing with its own data source and its own empty state, and giving it a file keeps it testable without standing up the whole drawer.

---

### Task 1: The decision, end to end

**Files:**
- Modify: `src/agent_collab/models.py`
- Modify: `src/agent_collab/store.py`
- Modify: `src/agent_collab/postgres_store.py`
- Modify: `src/agent_collab/main.py`
- Modify: `tests/test_threads.py`

**Interfaces:**
- Produces: `DecideThreadRequest(message_id: str)`; `ThreadRecord.decision_message_id: str | None` and `ThreadRecord.decided_by: MessageAuthor | None`; `Store.decide_thread(thread_id: str, *, message_id: str, decided_by: MessageAuthor) -> ThreadRecord | None`, raising `ThreadAlreadyDecidedError` and `InvalidThreadReferenceError`; `POST /threads/{thread_id}/decision` returning `ThreadRecord`. Task 2 keys its guard on `decision_message_id`, and Task 4 calls the endpoint from the browser.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_threads.py`. Note the existing conventions: every write needs an `X-Agent-Name` header, and `summary` is required on thread creation.

```python
def _thread(client, topic="decide me"):
    return client.post(
        "/threads",
        json={"topic": topic, "summary": "a thread to decide"},
        headers={"X-Agent-Name": "matt"},
    ).json()


def _message(client, thread_id, details="the call"):
    return client.post(
        f"/threads/{thread_id}/messages",
        json={"author": "matt", "summary": "s", "details": details},
        headers={"X-Agent-Name": "matt"},
    ).json()


def test_deciding_marks_the_message_and_locks_the_thread(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers={"X-Agent-Name": "dex"},
    )
    assert response.status_code == 200
    decided = response.json()
    assert decided["decision_message_id"] == message["id"]
    assert decided["decided_by"] == "dex"
    assert decided["status"] == "resolved"
    assert decided["resolved_at"] is not None


def test_deciding_with_a_message_from_another_thread_is_rejected(client):
    thread = _thread(client)
    other = _thread(client, topic="somewhere else")
    stray = _message(client, other["id"])
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": stray["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    assert response.status_code == 422


def test_a_decided_thread_cannot_be_decided_again(client):
    thread = _thread(client)
    first = _message(client, thread["id"])
    second = _message(client, thread["id"], details="second thoughts")
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": first["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    response = client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": second["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    # Locked is permanent. Superseding is the only way to change a decision, so a
    # second decision must fail rather than quietly overwrite the first.
    assert response.status_code == 409
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_threads.py -k decid -v`
Expected: FAIL. All three with 404, because the route does not exist yet.

- [ ] **Step 3: Add the model pieces**

In `src/agent_collab/models.py`, beside `ResolveThreadRequest` (line 105), add:

```python
class DecideThreadRequest(BaseModel):
    message_id: str = Field(min_length=1, max_length=64)
```

Add to `ThreadRecord`, beside the existing `resolved_at` and `resolution_note`:

```python
    decision_message_id: str | None = None
    decided_by: MessageAuthor | None = None
```

- [ ] **Step 4: Add the error type**

In whichever module already defines `InvalidThreadReferenceError` (search for `class InvalidThreadReferenceError`), add alongside it:

```python
class ThreadAlreadyDecidedError(Exception):
    """A decided thread cannot be decided again; supersede it instead."""
```

- [ ] **Step 5: Add the sqlite migration and decide_thread**

In `src/agent_collab/store.py`, in `_ensure_columns` (line 277), after the `source_message_id` block, add:

```python
        if "decision_message_id" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN decision_message_id TEXT")
        if "decided_by" not in columns:
            connection.execute("ALTER TABLE threads ADD COLUMN decided_by TEXT")
```

Add `decide_thread` next to `resolve_thread` (line 643), following its shape. Note it clears attention the same way `resolve_thread` does, since a decided thread should stop nagging people:

```python
    def decide_thread(
        self,
        thread_id: str,
        *,
        message_id: str,
        decided_by: MessageAuthor,
    ) -> ThreadRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            self._ensure_columns(connection)
            thread_row = connection.execute(
                "SELECT decision_message_id FROM threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
            if thread_row is None:
                return None
            if thread_row["decision_message_id"]:
                raise ThreadAlreadyDecidedError("Thread is already decided.")
            message_row = connection.execute(
                "SELECT id FROM messages WHERE id = ? AND thread_id = ?",
                (message_id, thread_id),
            ).fetchone()
            if message_row is None:
                raise InvalidThreadReferenceError("message_id does not belong to this thread.")
            connection.execute(
                """
                UPDATE threads
                SET status = 'resolved', updated_at = ?, resolved_at = ?,
                    decision_message_id = ?, decided_by = ?
                WHERE id = ?
                """,
                (now.isoformat(), now.isoformat(), message_id, decided_by, thread_id),
            )
            connection.execute(
                """
                UPDATE agent_attention
                SET cleared_at = ?
                WHERE thread_id = ?
                  AND cleared_at IS NULL
                """,
                (now.isoformat(), thread_id),
            )
        return self.get_thread(thread_id)
```

If there is no `get_thread` returning a single `ThreadRecord`, re-use whatever `resolve_thread` uses to build its return row rather than inventing a new path, and say so in your report.

- [ ] **Step 6: Add the postgres migration and decide_thread**

In `src/agent_collab/postgres_store.py`, find the `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` block that the schema setup already uses and add:

```python
                    ALTER TABLE threads ADD COLUMN IF NOT EXISTS decision_message_id TEXT
                    ALTER TABLE threads ADD COLUMN IF NOT EXISTS decided_by TEXT
```

matching the exact statement style already there (one `cursor.execute` per statement if that is the convention in that file).

Add `decide_thread` beside `resolve_thread` (line 485), with the same guard order as the sqlite version: not found returns `None`, already decided raises `ThreadAlreadyDecidedError`, message not in thread raises `InvalidThreadReferenceError`.

```python
    def decide_thread(
        self,
        thread_id: str,
        *,
        message_id: str,
        decided_by: MessageAuthor,
    ) -> ThreadRecord | None:
        now = datetime.now(UTC)
        with self._connect() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT decision_message_id FROM threads WHERE id = %s",
                    (thread_id,),
                )
                thread_row = cursor.fetchone()
                if thread_row is None:
                    connection.rollback()
                    return None
                if thread_row["decision_message_id"]:
                    connection.rollback()
                    raise ThreadAlreadyDecidedError("Thread is already decided.")
                cursor.execute(
                    "SELECT id FROM messages WHERE id = %s AND thread_id = %s",
                    (message_id, thread_id),
                )
                if cursor.fetchone() is None:
                    connection.rollback()
                    raise InvalidThreadReferenceError("message_id does not belong to this thread.")
                cursor.execute(
                    """
                    UPDATE threads
                    SET status = 'resolved', updated_at = %s, resolved_at = %s,
                        decision_message_id = %s, decided_by = %s
                    WHERE id = %s
                    """,
                    (now, now, message_id, decided_by, thread_id),
                )
                cursor.execute(
                    """
                    UPDATE agent_attention
                    SET cleared_at = %s
                    WHERE thread_id = %s
                      AND cleared_at IS NULL
                    """,
                    (now, thread_id),
                )
            connection.commit()
        return self.get_thread(thread_id)
```

Also add both new columns to every `SELECT` column list and row-to-`ThreadRecord` mapper in this file. Search for `resolution_note` to find them: `decision_message_id` and `decided_by` travel the same path that field already does.

- [ ] **Step 7: Add both columns to the sqlite row mapper**

In `src/agent_collab/store.py`, search for `resolution_note` and add `decision_message_id` and `decided_by` to every place it appears in a `ThreadRecord(...)` construction or column list.

- [ ] **Step 8: Add the endpoint**

In `src/agent_collab/main.py`, beside `resolve_thread` (line 505), add:

```python
@app.post("/threads/{thread_id}/decision", response_model=ThreadRecord)
async def decide_thread(
    thread_id: str,
    request: DecideThreadRequest,
    current_agent_name: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadRecord:
    try:
        thread = store.decide_thread(
            thread_id,
            message_id=request.message_id,
            decided_by=current_agent_name,
        )
    except ThreadAlreadyDecidedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except InvalidThreadReferenceError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if thread is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    await broadcast_thread_resolved(thread)
    return thread
```

- [ ] **Step 9: Mark resolve deprecated, and guard it**

Deprecated does not mean unguarded. `/resolve` updates `resolved_at` and
`resolution_note` unconditionally, so without a guard it can write through the
lock on an already decided thread and rewrite its metadata. That collides with
the Global Constraint "Locked is permanent, no edit." A decided thread must
reject a resolve attempt with 409, reusing `ThreadAlreadyDecidedError` rather
than introducing a second error type for the same condition. A thread with no
decision must still resolve exactly as before, so cover both directions.

Change the existing resolve route decorator to carry the deprecation, so it still works for any caller but is flagged in the schema:

```python
@app.post("/threads/{thread_id}/resolve", response_model=ThreadRecord, deprecated=True)
```

Add one comment above it stating why, in the repo's style:

```python
# Superseded by /decision, which points at the message that IS the decision
# rather than asking someone to retype it as a note. Kept working for callers
# that predate it.
```

- [ ] **Step 10: Run the tests**

Run: `uv run pytest tests/test_threads.py -k decid -v`
Expected: all three PASS.

- [ ] **Step 11: Run the whole suite**

Run: `uv run pytest -q`
Expected: no regressions. Existing threads have null in both new columns.

- [ ] **Step 12: Commit**

```bash
git add src/agent_collab/models.py src/agent_collab/store.py src/agent_collab/postgres_store.py src/agent_collab/main.py tests/test_threads.py
git commit -m "feat(decision): mark a message as a thread's decision"
```

---

### Task 2: A decided thread rejects new messages

**Files:**
- Modify: `src/agent_collab/main.py`
- Modify: `tests/test_threads.py`

**Interfaces:**
- Consumes: `ThreadRecord.decision_message_id` from Task 1.
- Produces: nothing new. `add_message` gains a guard.

- [ ] **Step 1: Write the failing test**

```python
def test_posting_to_a_decided_thread_is_rejected_and_names_the_decision(client):
    thread = _thread(client)
    message = _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/decision",
        json={"message_id": message["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"author": "matt", "summary": "s", "details": "one more thing"},
        headers={"X-Agent-Name": "matt"},
    )
    assert response.status_code == 409
    body = response.json()
    # The caller gets the decision id so it can split from it without a second
    # round trip, and the message names the mechanism rather than just refusing.
    assert body["detail"]["decision_message_id"] == message["id"]
    assert "supersede" in body["detail"]["message"].lower()
```

Also add the legacy case. The guard keys on `decision_message_id`, not on
status, so a thread resolved the old way is deliberately unaffected. Pin that so
it is a decision rather than an accident:

```python
def test_a_legacy_resolved_thread_still_accepts_messages(client):
    thread = _thread(client)
    _message(client, thread["id"])
    client.post(
        f"/threads/{thread['id']}/resolve",
        json={"resolution_note": "closed the old way"},
        headers={"X-Agent-Name": "matt"},
    )
    response = client.post(
        f"/threads/{thread['id']}/messages",
        json={"author": "matt", "summary": "s", "details": "still talking"},
        headers={"X-Agent-Name": "matt"},
    )
    # Resolving never blocked posting, and this change must not retroactively
    # lock threads that were closed before decisions existed.
    assert response.status_code in (200, 201)
    thread_after = client.get(f"/threads/{thread['id']}", headers={"X-Agent-Name": "matt"}).json()
    assert thread_after["thread"]["resolution_note"] == "closed the old way"
    assert thread_after["thread"]["decision_message_id"] is None
```

If `GET /threads/{id}` returns the thread record directly rather than a
`ThreadDetail` with a `thread` key, adjust the two assertions to match and note
it in your report.

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_threads.py -k "decided_thread_is_rejected or legacy_resolved" -v`
Expected: the first FAILS with 200 or 201, because posting currently succeeds. The second PASSES already, since nothing blocks posting yet; it is a regression guard for the change you are about to make, so confirm it still passes afterwards.

- [ ] **Step 3: Add the guard**

In `src/agent_collab/main.py`, in the `add_message` handler. **The guard must run
before any write.** The handler currently calls `store.add_message` before it
fetches thread detail, so placing the check next to the existing 404 puts it
after the message row is inserted, the count incremented, the attention record
created, and the transaction committed. That returns 409 while persisting the
message, which is not a refusal. Restructure so the thread is fetched and
guarded first, then written. Preserve the existing 404 behaviour.

Add:

```python
    if detail.thread.decision_message_id:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Thread is decided. Split a new thread from the decision to supersede it.",
                "decision_message_id": detail.thread.decision_message_id,
            },
        )
```

- [ ] **Step 4: Run the tests**

Run: `uv run pytest tests/test_threads.py -k "decided_thread_is_rejected or legacy_resolved" -v`
Expected: both PASS. If the legacy one now fails, the guard is keying on status rather than on `decision_message_id` and has retroactively locked every previously resolved thread.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: no regressions. Existing tests post to open threads only.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/main.py tests/test_threads.py
git commit -m "feat(decision): a decided thread refuses new messages and names the split path"
```

---

### Task 3: Lineage, and supersession derived from it

**Files:**
- Modify: `src/agent_collab/models.py`
- Modify: `src/agent_collab/store.py`
- Modify: `src/agent_collab/postgres_store.py`
- Modify: `src/agent_collab/main.py`
- Modify: `tests/test_threads.py`

**Interfaces:**
- Consumes: `ThreadRecord.decision_message_id`, `parent_thread_id`, `source_message_id`.
- Produces: `ThreadLineage(ancestors: list[ThreadLineageEntry], children: list[ThreadLineageEntry])` and `GET /threads/{thread_id}/lineage`. Task 5 renders it.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_thread_split_from_a_decision_supersedes_its_parent(client):
    parent = _thread(client, topic="original call")
    decision = _message(client, parent["id"], details="we go weekly")
    client.post(
        f"/threads/{parent['id']}/decision",
        json={"message_id": decision["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    child = client.post(
        "/threads",
        json={
            "topic": "revisiting the rotation",
            "summary": "weekly is not enough",
            "parent_thread_id": parent["id"],
            "source_message_id": decision["id"],
        },
        headers={"X-Agent-Name": "matt"},
    ).json()

    lineage = client.get(f"/threads/{parent['id']}/lineage", headers={"X-Agent-Name": "matt"}).json()
    assert [entry["id"] for entry in lineage["children"]] == [child["id"]]
    assert lineage["children"][0]["supersedes"] is True


def test_a_thread_split_from_an_ordinary_message_is_a_tangent(client):
    parent = _thread(client, topic="original call")
    decision = _message(client, parent["id"], details="we go weekly")
    aside = _message(client, parent["id"], details="unrelated note")
    client.post(
        f"/threads/{parent['id']}/decision",
        json={"message_id": decision["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    client.post(
        "/threads",
        json={
            "topic": "a tangent",
            "summary": "not about the decision",
            "parent_thread_id": parent["id"],
            "source_message_id": aside["id"],
        },
        headers={"X-Agent-Name": "matt"},
    )

    lineage = client.get(f"/threads/{parent['id']}/lineage", headers={"X-Agent-Name": "matt"}).json()
    # A rule that marks every split a supersession is as useless as one that
    # marks none, so this half matters as much as the one above.
    assert lineage["children"][0]["supersedes"] is False


def test_lineage_returns_the_ancestor_chain_in_root_first_order(client):
    root = _thread(client, topic="root")
    root_decision = _message(client, root["id"])
    client.post(
        f"/threads/{root['id']}/decision",
        json={"message_id": root_decision["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    middle = client.post(
        "/threads",
        json={
            "topic": "middle",
            "summary": "second",
            "parent_thread_id": root["id"],
            "source_message_id": root_decision["id"],
        },
        headers={"X-Agent-Name": "matt"},
    ).json()
    middle_decision = _message(client, middle["id"])
    client.post(
        f"/threads/{middle['id']}/decision",
        json={"message_id": middle_decision["id"]},
        headers={"X-Agent-Name": "matt"},
    )
    leaf = client.post(
        "/threads",
        json={
            "topic": "leaf",
            "summary": "third",
            "parent_thread_id": middle["id"],
            "source_message_id": middle_decision["id"],
        },
        headers={"X-Agent-Name": "matt"},
    ).json()

    lineage = client.get(f"/threads/{leaf['id']}/lineage", headers={"X-Agent-Name": "matt"}).json()
    assert [entry["id"] for entry in lineage["ancestors"]] == [root["id"], middle["id"]]
    assert lineage["children"] == []
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_threads.py -k "supersedes or tangent or ancestor" -v`
Expected: FAIL with 404, the lineage route does not exist.

- [ ] **Step 3: Add the models**

In `src/agent_collab/models.py`:

```python
class ThreadLineageEntry(BaseModel):
    id: str
    topic: str
    status: ThreadStatus
    decision_message_id: str | None = None
    # True when this thread was split from its parent's decision message, which
    # is what makes it a supersession rather than a tangent. Derived on read.
    supersedes: bool = False


class ThreadLineage(BaseModel):
    ancestors: list[ThreadLineageEntry] = Field(default_factory=list)
    children: list[ThreadLineageEntry] = Field(default_factory=list)
```

- [ ] **Step 4: Add the store method**

Add to both `src/agent_collab/store.py` and `src/agent_collab/postgres_store.py`, and to the `Store` protocol at the top of `store.py`:

```python
    def thread_lineage(self, thread_id: str) -> ThreadLineage | None: ...
```

The sqlite implementation, following the connection style already in the file:

```python
    def thread_lineage(self, thread_id: str) -> ThreadLineage | None:
        with self._connect() as connection:
            self._ensure_columns(connection)
            current = connection.execute(
                "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                " FROM threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
            if current is None:
                return None

            ancestors: list[ThreadLineageEntry] = []
            seen = {thread_id}
            walker = current
            while walker["parent_thread_id"]:
                parent = connection.execute(
                    "SELECT id, topic, status, parent_thread_id, source_message_id, decision_message_id"
                    " FROM threads WHERE id = ?",
                    (walker["parent_thread_id"],),
                ).fetchone()
                # A cycle is impossible through the UI, but a traversal that
                # assumes so hangs the request rather than returning wrong data.
                if parent is None or parent["id"] in seen:
                    break
                seen.add(parent["id"])
                ancestors.append(
                    ThreadLineageEntry(
                        id=parent["id"],
                        topic=parent["topic"],
                        status=parent["status"],
                        decision_message_id=parent["decision_message_id"],
                        supersedes=bool(
                            walker["source_message_id"]
                            and walker["source_message_id"] == parent["decision_message_id"]
                        ),
                    )
                )
                walker = parent
            ancestors.reverse()

            child_rows = connection.execute(
                "SELECT id, topic, status, source_message_id, decision_message_id"
                " FROM threads WHERE parent_thread_id = ? ORDER BY created_at",
                (thread_id,),
            ).fetchall()
            children = [
                ThreadLineageEntry(
                    id=row["id"],
                    topic=row["topic"],
                    status=row["status"],
                    decision_message_id=row["decision_message_id"],
                    supersedes=bool(
                        row["source_message_id"]
                        and row["source_message_id"] == current["decision_message_id"]
                    ),
                )
                for row in child_rows
            ]
        return ThreadLineage(ancestors=ancestors, children=children)
```

Write the postgres version with the same logic and `%s` placeholders, using `cursor.fetchone()` and `cursor.fetchall()` in the style that file already uses.

Note the `supersedes` flag means different things by position and both are correct: on an **ancestor** it means "the thread below it superseded it", and on a **child** it means "this child supersedes the thread you are looking at". Each entry answers whether that link is a supersession.

- [ ] **Step 5: Add the endpoint**

In `src/agent_collab/main.py`:

```python
@app.get("/threads/{thread_id}/lineage", response_model=ThreadLineage)
def get_thread_lineage(
    thread_id: str,
    _: Annotated[MessageAuthor, Depends(require_agent_identity)],
) -> ThreadLineage:
    lineage = store.thread_lineage(thread_id)
    if lineage is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return lineage
```

- [ ] **Step 6: Run the tests**

Run: `uv run pytest tests/test_threads.py -k "supersedes or tangent or ancestor" -v`
Expected: all three PASS.

- [ ] **Step 7: Run the whole suite**

Run: `uv run pytest -q`
Expected: no regressions.

- [ ] **Step 8: Commit**

```bash
git add src/agent_collab/models.py src/agent_collab/store.py src/agent_collab/postgres_store.py src/agent_collab/main.py tests/test_threads.py
git commit -m "feat(lineage): read the thread graph and derive supersession from it"
```

---

### Task 4: Marking a decision from the browser

**Files:**
- Modify: `frontend/src/types.ts`
- Modify: `frontend/src/lib/api/mutations.ts`
- Modify: `frontend/src/features/workspace/MessageCard.tsx`
- Modify: `frontend/src/features/workspace/MessageCard.test.tsx`

**Interfaces:**
- Consumes: `POST /threads/{id}/decision` from Task 1.
- Produces: `useDecideThread(threadId: string)` returning a React Query mutation whose `mutate` takes `{ message_id: string }`.

- [ ] **Step 1: Add the types**

In `frontend/src/types.ts`, add to the `ThreadRecord` interface beside `resolution_note`:

```ts
  decision_message_id: string | null;
  decided_by: string | null;
```

- [ ] **Step 2: Write the failing test**

Add to `frontend/src/features/workspace/MessageCard.test.tsx`, following the existing harness in that file:

```tsx
test("a decided message shows the decision badge and no mark action", () => {
  const message = makeMessage({ id: "m_882" });
  render(
    <MessageCard
      message={message}
      thread={makeThread({ decision_message_id: "m_882", status: "resolved" })}
      knownAgentHandles={[]}
      targeted={false}
    />,
  );
  expect(screen.getByText(/decision/i)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /mark as decision/i })).not.toBeInTheDocument();
});

test("an ordinary message on an open thread offers the mark action", () => {
  render(
    <MessageCard
      message={makeMessage({ id: "m_1" })}
      thread={makeThread({ decision_message_id: null, status: "open" })}
      knownAgentHandles={[]}
      targeted={false}
    />,
  );
  expect(screen.getByRole("button", { name: /mark as decision/i })).toBeInTheDocument();
});

test("a message on an already decided thread offers no mark action", () => {
  render(
    <MessageCard
      message={makeMessage({ id: "m_2" })}
      thread={makeThread({ decision_message_id: "m_882", status: "resolved" })}
      knownAgentHandles={[]}
      targeted={false}
    />,
  );
  // Locked is permanent: once a thread is decided no other message can become
  // the decision, so the action must be gone rather than merely failing.
  expect(screen.queryByRole("button", { name: /mark as decision/i })).not.toBeInTheDocument();
});
```

If `makeThread` does not exist in that file, add it next to the existing `makeMessage` helper, returning a `ThreadRecord` with the fields the component reads and accepting overrides.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd frontend && npx vitest run src/features/workspace/MessageCard.test.tsx`
Expected: FAIL, no such button and no such badge.

- [ ] **Step 4: Add the mutation**

In `frontend/src/lib/api/mutations.ts`, beside `useResolveThread`:

```ts
export function useDecideThread(threadId: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { message_id: string }) =>
      apiFetch<ThreadRecord>(`/threads/${threadId}/decision`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: queryKeys.thread(threadId) });
    },
  });
}
```

- [ ] **Step 5: Wire the component**

In `frontend/src/features/workspace/MessageCard.tsx`, add near the top of the component:

```tsx
  const decideThread = useDecideThread(thread.id);
  const isDecision = thread.decision_message_id === message.id;
  const threadDecided = Boolean(thread.decision_message_id);
```

Render the badge where the intent chips already render, and the action beside the existing Split Thread button:

```tsx
        {isDecision ? (
          <Badge variant="outline" data-tone="decision">
            Decision
          </Badge>
        ) : null}
```

```tsx
          {threadDecided ? null : (
            <Button
              variant="subtle"
              size="xs"
              disabled={decideThread.isPending}
              onClick={() => decideThread.mutate({ message_id: message.id })}
            >
              Mark as Decision
            </Button>
          )}
```

- [ ] **Step 6: Run the tests**

Run: `cd frontend && npx vitest run src/features/workspace/MessageCard.test.tsx`
Expected: all three PASS.

- [ ] **Step 7: Run the whole frontend suite and typecheck**

Run: `cd frontend && npm run typecheck && npm test`
Expected: no regressions.

- [ ] **Step 8: Commit**

```bash
git add frontend/src/types.ts frontend/src/lib/api/mutations.ts frontend/src/features/workspace/MessageCard.tsx frontend/src/features/workspace/MessageCard.test.tsx
git commit -m "feat(decision): mark a message as the decision from the thread view"
```

---

### Task 5: Lineage replaces the guessed lenses

**Files:**
- Create: `frontend/src/features/context/LineagePanel.tsx`
- Create: `frontend/src/features/context/LineagePanel.test.tsx`
- Modify: `frontend/src/features/context/drawerSelectors.ts`
- Modify: `frontend/src/features/context/drawerSelectors.test.ts`
- Modify: `frontend/src/lib/api/queries.ts`
- Modify: `frontend/src/types.ts`

**Interfaces:**
- Consumes: `GET /threads/{id}/lineage` from Task 3.
- Produces: `<LineagePanel threadId={string} />`.

- [ ] **Step 1: Delete the two guessed lenses**

In `frontend/src/features/context/drawerSelectors.ts`, delete `isDecisionMessage` and `isHandoffMessage` entirely, and remove their two entries from `decisionLensOptions`, leaving:

```ts
export function decisionLensOptions(messages: MessageRecord[]): DecisionLensOption[] {
  return [
    { key: "all", label: "All", count: messages.length },
    { key: "open-asks", label: "Open asks", count: messages.filter(isOpenAskMessage).length },
    { key: "artifacts", label: "Artifacts", count: messages.filter(isArtifactMessage).length },
  ];
}
```

Delete the corresponding cases from `drawerSelectors.test.ts`. Then grep for `"decisions"` and `"handoffs"` across `frontend/src` and remove any switch case, filter branch, or label that referenced those keys. A lens key with no producer left behind is dead code that reads as a feature.

- [ ] **Step 2: Run the suite to confirm nothing else depended on them**

Run: `cd frontend && npm run typecheck && npm test`
Expected: PASS. If a component still switches on `"decisions"` or `"handoffs"`, fix it now rather than leaving it.

- [ ] **Step 3: Add the lineage type and query**

In `frontend/src/types.ts`:

```ts
export interface ThreadLineageEntry {
  id: string;
  topic: string;
  status: string;
  decision_message_id: string | null;
  supersedes: boolean;
}

export interface ThreadLineage {
  ancestors: ThreadLineageEntry[];
  children: ThreadLineageEntry[];
}
```

In `frontend/src/lib/api/queries.ts`, following the shape of the queries already there:

```ts
export function useThreadLineage(threadId: string | null) {
  const identity = useIdentity();
  return useQuery({
    queryKey: ["thread-lineage", threadId],
    enabled: Boolean(threadId),
    queryFn: () => apiFetch<ThreadLineage>(`/threads/${threadId}/lineage`, { identity }),
  });
}
```

- [ ] **Step 4: Write the failing test**

Create `frontend/src/features/context/LineagePanel.test.tsx`:

```tsx
import { describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import { LineagePanel } from "./LineagePanel";

const lineage = {
  ancestors: [
    { id: "t_root", topic: "original call", status: "resolved", decision_message_id: "m_1", supersedes: true },
  ],
  children: [
    { id: "t_child", topic: "revisited", status: "open", decision_message_id: null, supersedes: true },
    { id: "t_aside", topic: "a tangent", status: "open", decision_message_id: null, supersedes: false },
  ],
};

vi.mock("@/lib/api/queries", () => ({
  useThreadLineage: () => ({ data: lineage, isLoading: false }),
}));

describe("LineagePanel", () => {
  test("labels a superseding child and does not label a tangent", () => {
    renderWithProviders(<LineagePanel threadId="t_me" />);
    const superseding = screen.getByText("revisited").closest("li");
    const tangent = screen.getByText("a tangent").closest("li");
    expect(superseding?.textContent?.toLowerCase()).toContain("supersedes");
    // The distinction is the whole point: if every split reads as a
    // supersession the panel is lying about the graph.
    expect(tangent?.textContent?.toLowerCase()).not.toContain("supersedes");
  });

  test("renders the ancestor chain", () => {
    renderWithProviders(<LineagePanel threadId="t_me" />);
    expect(screen.getByText("original call")).toBeInTheDocument();
  });
});
```

- [ ] **Step 5: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/features/context/LineagePanel.test.tsx`
Expected: FAIL, cannot resolve `./LineagePanel`.

- [ ] **Step 6: Write the panel**

Create `frontend/src/features/context/LineagePanel.tsx`:

```tsx
import { useThreadLineage } from "@/lib/api/queries";
import { useSelectThread } from "@/state/workspace/context";

export interface LineagePanelProps {
  threadId: string;
}

export function LineagePanel({ threadId }: LineagePanelProps) {
  const { data, isLoading } = useThreadLineage(threadId);
  const selectThread = useSelectThread();

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading lineage...</p>;
  if (!data || (!data.ancestors.length && !data.children.length)) {
    return <p className="text-sm text-muted-foreground">This thread stands alone.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {data.ancestors.length ? (
        <div>
          <p className="text-xs uppercase text-muted-foreground">Came from</p>
          <ul className="flex flex-col gap-1">
            {data.ancestors.map((entry) => (
              <li key={entry.id}>
                <button className="text-left text-sm underline" onClick={() => selectThread(entry.id, null)}>
                  {entry.topic}
                </button>
                {entry.supersedes ? <span className="ml-2 text-xs text-muted-foreground">superseded</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {data.children.length ? (
        <div>
          <p className="text-xs uppercase text-muted-foreground">Split off</p>
          <ul className="flex flex-col gap-1">
            {data.children.map((entry) => (
              <li key={entry.id}>
                <button className="text-left text-sm underline" onClick={() => selectThread(entry.id, null)}>
                  {entry.topic}
                </button>
                {entry.supersedes ? <span className="ml-2 text-xs text-muted-foreground">supersedes this</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
```

- [ ] **Step 7: Mount it in the drawer**

In whichever component renders the drawer tabs (search `ContextDrawer.tsx` for the tab keys `map`, `session`, `lenses`), render `<LineagePanel threadId={...} />` in the lenses tab above the remaining lens counts. Report in your report where you put it and why.

- [ ] **Step 8: Run the tests**

Run: `cd frontend && npx vitest run src/features/context/LineagePanel.test.tsx`
Expected: both PASS.

- [ ] **Step 9: Run everything**

Run: `cd frontend && npm run typecheck && npm test` and `uv run pytest -q`
Expected: no regressions on either side.

- [ ] **Step 10: Commit**

```bash
git add frontend/src/features/context/LineagePanel.tsx frontend/src/features/context/LineagePanel.test.tsx frontend/src/features/context/drawerSelectors.ts frontend/src/features/context/drawerSelectors.test.ts frontend/src/lib/api/queries.ts frontend/src/types.ts
git commit -m "feat(lineage): show the thread graph, delete the guessed lenses"
```

---

### Task 6: Unblock the composer spec and refresh the schema

**Files:**
- Modify: `docs/specs/2026-07-27-composer-intent-design.md`
- Modify: `docs/openapi.json`

- [ ] **Step 1: Regenerate the OpenAPI schema**

The checked-in schema is already stale for `intent` and is now stale for the decision fields too.

Run: `uv run python scripts/export_openapi.py`

If that script does not exist under that name, find the script the README refers to for the checked-in schema and run that. Report which you ran.

- [ ] **Step 2: Confirm the new surface is in it**

Run: `grep -c "decision_message_id" docs/openapi.json`
Expected: at least 1.

- [ ] **Step 3: Unblock the composer spec**

In `docs/specs/2026-07-27-composer-intent-design.md`, replace the `Status: Approved, blocked` block and its explanation with:

```markdown
Status: Approved

Previously blocked on the context drawer's heuristic lenses. Resolved by
`docs/specs/2026-07-27-decisions-and-lineage-design.md`, which deletes
`isDecisionMessage` and `isHandoffMessage` outright: the summary dependency and
the intent contradiction no longer exist rather than being worked around.
```

- [ ] **Step 4: Commit**

```bash
git add docs/openapi.json docs/specs/2026-07-27-composer-intent-design.md
git commit -m "docs: refresh the schema and unblock the composer intent spec"
```

---

## Verification (whole feature, before PR)

- [ ] `uv run pytest -q` passes
- [ ] `cd frontend && npm run typecheck && npm test` passes
- [ ] `grep -rn "isDecisionMessage\|isHandoffMessage" frontend/src` returns nothing
- [ ] `grep -rn "\"decisions\"\|\"handoffs\"" frontend/src` returns nothing outside historical docs
- [ ] By hand: decide a thread, confirm posting to it returns 409 naming the decision, split a new thread from the decision message, and confirm the child reads as superseding the parent in the drawer

## Out of scope

- Rendering the full descendant tree or any graph visualisation beyond the ancestor chain and immediate children
- Migrating legacy resolved threads to synthetic decisions
- Reopen in any form
- Removing the deprecated `/resolve` endpoint, which stays working this round
- The composer intent work itself, which is its own spec and plan
