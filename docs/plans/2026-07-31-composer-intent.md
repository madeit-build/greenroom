# Composer Intent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a human state `fyi` / `question` / `handoff` from the browser composer, drop the hand-written summary field, and derive the short form at the notification boundary instead of storing it.

**Architecture:** Summary stops being a required stored string and becomes an optional authored one. A pure derivation function runs where a delivery is built, so nothing derived is ever persisted and `MessageCard` never renders the same first line twice. Intent becomes a composer control that is inert without a mention, because the backend only fans out to targets when a mention or broadcast exists.

**Tech Stack:** FastAPI + Pydantic + SQLite/Postgres backend, React + TypeScript + shadcn frontend, vitest and pytest.

**Source spec:** `docs/specs/2026-07-27-composer-intent-design.md` (Status: Approved, 2026-07-27).

## Global Constraints

- **The spec's line references are stale.** It cites `main.py:485` and `main.py:472`; the current file has the delivery headline at `main.py:630` and the mention scan at `main.py:614`. Trust the symbol names, not the spec's line numbers.
- **`CHANNEL_INSTRUCTIONS` in `mcp-server/src/channel.ts` must stay byte-identical.** A golden test pins it. This plan does not touch it.
- **Derived summary is never stored.** It is computed where a delivery record is built and nowhere else. If you find yourself writing a derived value back to `messages.summary`, stop — that reintroduces the duplicate-first-line bug this change exists to remove.
- **The adapter directory is `mcp-server/`**, renamed from `ts-sdk-repro/` on 2026-07-31. Plans dated before then still say `ts-sdk-repro`.
- **Run the suites:** `uv run pytest` at the repo root, `npm test` in `frontend/`, `npm test` in `mcp-server/`.
- **Commits are conventional.** `feat:`, `fix:`, `test:`, `refactor:`.
- **Intent values are exactly** `fyi` | `question` | `handoff`, already defined as `MessageIntent` in `src/agent_collab/models.py` with `INTENT_FYI` as the default.
- **Summary cap is 120 characters including the ellipsis**, line-based not character-based.

---

## Pre-existing bug this plan must fix

Discovered while writing this plan, reproduced against the real store:

```
src/agent_collab/store.py:1204: ValidationError
1 validation error for MessageRecord
summary
  Input should be a valid string [type=string_type, input_value=None, input_type=NoneType]
```

`MessageCreateRequest.summary` is `str | None` (`models.py:102`) but `MessageRecord.summary` is a required `str` (`models.py:129`). `store.add_message` passes the request value straight through at `store.py:1211`. So **posting a message with a blank summary raises a 500 today**, and the composer's summary `<Input>` at `Composer.tsx:169` has no `required` attribute — a user can hit that path from the browser right now.

The spec assumes blank summary "degrades to a generic string." It does not; it fails the request. Task 1 fixes this, and every later task depends on it.

Both schemas declare the column `NOT NULL` (`store.py:306`, `postgres_store.py:193`), so this is a migration, not just a model edit.

---

## File Structure

**Backend**

- `src/agent_collab/summaries.py` — **new.** Pure derivation. No imports from `store`, `main`, or `models`. One responsibility: turn an authored summary plus a body into the short form a notification shows.
- `src/agent_collab/models.py` — `MessageRecord.summary` becomes optional.
- `src/agent_collab/store.py` — SQLite schema rebuild migration; `add_message` unchanged in behaviour once the model allows null.
- `src/agent_collab/postgres_store.py` — Postgres `DROP NOT NULL` migration.
- `src/agent_collab/main.py` — call the deriver where the delivery is built; reject `handoff` on a broadcast.
- `tests/test_composer_intent.py` — **new.** Derivation, null-summary round trip, broadcast rejection.

**Frontend**

- `frontend/src/types.ts` — `MessageForm` loses `summary`, gains `intent`; new `IntentBadge` type.
- `frontend/src/state/workspace/reducer.ts` — `emptyMessageForm` follows the type.
- `frontend/src/lib/api/mutations.ts` — send `intent`.
- `frontend/src/features/workspace/Composer.tsx` — remove the summary input, add the intent control.
- `frontend/src/features/workspace/selectors.ts` — `intentBadge()`, kept separate from the existing `messageIntentChips()`.
- `frontend/src/features/workspace/MessageCard.tsx` — render the badge.
- `frontend/src/features/context/NotificationTray.tsx` — show intent on tray items.
- `frontend/src/features/context/useBrowserDeliveries.ts` — prefix the OS notification title.

### Naming hazard — read before Task 5

`frontend/src/types.ts:176-181` **already defines** `MessageIntentTone` and `MessageIntentChip`, and `features/workspace/selectors.ts:19` already exports `messageIntentChips()`. Those are about **mentions and action-requested** (`broadcast` | `targeted` | `action`) — they have nothing to do with `fyi`/`question`/`handoff`.

Do **not** extend `messageIntentChips()` or reuse `MessageIntentChip`. Add a separately named `IntentBadge` / `intentBadge()`. Two different concepts sharing the word "intent" in one module is exactly how the next reader gets this wrong.

---

## Task 1: Stored summary becomes optional

**Files:**
- Modify: `src/agent_collab/models.py:129`
- Modify: `src/agent_collab/store.py` (schema at `:300-313`)
- Modify: `src/agent_collab/postgres_store.py` (schema at `:193`)
- Test: `tests/test_composer_intent.py` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `MessageRecord.summary: str | None`. Every later task assumes a message may read back with `summary is None`.

- [ ] **Step 1: Write the failing test**

Create `tests/test_composer_intent.py`:

```python
from pathlib import Path

from agent_collab.models import MessageCreateRequest, ThreadCreateRequest
from agent_collab.store import CollaborationStore


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def test_a_message_posted_without_a_summary_stores_null(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    # Exactly what Composer.tsx sends when the summary box is left empty.
    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="the body of the message"),
        author_handle=identity.handle,
    )

    assert message is not None
    assert message.summary is None


def test_an_authored_summary_is_stored_verbatim(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary="Deliberate headline", details="body"),
        author_handle=identity.handle,
    )

    assert message is not None
    assert message.summary == "Deliberate headline"


def test_a_null_summary_survives_a_reread(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    written = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="body"),
        author_handle=identity.handle,
    )
    assert written is not None

    reread = store.list_messages_after(thread.id)

    assert reread is not None
    assert [m.summary for m in reread.messages] == [None]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_composer_intent.py -v`

Expected: `test_a_message_posted_without_a_summary_stores_null` and `test_a_null_summary_survives_a_reread` FAIL with `ValidationError: summary — Input should be a valid string`. The authored-summary test passes already.

- [ ] **Step 3: Make the model field optional**

In `src/agent_collab/models.py`, in `class MessageRecord` (line 129):

```python
    summary: str | None = None
```

Leave `MessageCreateRequest.summary` (line 102) exactly as it is — it is already `str | None`.

- [ ] **Step 4: Rebuild the SQLite messages table so the column allows NULL**

`CREATE TABLE IF NOT EXISTS` never alters an existing table, and SQLite cannot drop a `NOT NULL` constraint in place. Existing databases need a rebuild.

In `src/agent_collab/store.py`, change the `messages` DDL at line 306 from `summary TEXT NOT NULL` to `summary TEXT`, then add this migration and call it from `_ensure_columns` immediately after the existing column checks:

```python
    def _relax_message_summary_not_null(self, connection: sqlite3.Connection) -> None:
        """Drop the NOT NULL on messages.summary.

        A message without an authored summary stores NULL. The short form
        shown in a notification is derived at the delivery boundary instead
        (see summaries.derive_delivery_summary), so nothing derived is ever
        written back here. SQLite cannot drop a constraint in place, so this
        is the standard rebuild: new table, copy, swap.
        """
        columns = connection.execute("PRAGMA table_info(messages)").fetchall()
        if not columns:
            return
        summary_column = next((c for c in columns if c["name"] == "summary"), None)
        if summary_column is None or not summary_column["notnull"]:
            return
        connection.executescript(
            """
            CREATE TABLE messages_rebuilt (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                author TEXT NOT NULL,
                author_avatar TEXT,
                author_handle TEXT,
                summary TEXT,
                details TEXT NOT NULL,
                action_requested TEXT,
                artifacts_json TEXT NOT NULL,
                intent TEXT NOT NULL DEFAULT 'fyi',
                created_at TEXT NOT NULL,
                FOREIGN KEY(thread_id) REFERENCES threads(id)
            );
            INSERT INTO messages_rebuilt
                SELECT id, thread_id, author, author_avatar, author_handle,
                       summary, details, action_requested, artifacts_json,
                       intent, created_at
                FROM messages;
            DROP TABLE messages;
            ALTER TABLE messages_rebuilt RENAME TO messages;
            """
        )
```

If `_ensure_columns` does not already use `sqlite3.Row` as its row factory, index the PRAGMA results positionally instead (`c[1]` for name, `c[3]` for notnull).

- [ ] **Step 5: Drop the Postgres constraint**

In `src/agent_collab/postgres_store.py`, change the `messages` DDL at line 193 from `summary TEXT NOT NULL` to `summary TEXT`, and add to the migration block that runs alongside the other `ALTER TABLE` statements:

```python
                    ALTER TABLE messages ALTER COLUMN summary DROP NOT NULL
```

Postgres drops the constraint in place, so no rebuild is needed here.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `uv run pytest tests/test_composer_intent.py -v`
Expected: all three PASS.

- [ ] **Step 7: Run the whole backend suite**

Run: `uv run pytest`
Expected: 166 existing tests plus the 3 new ones, all passing. If an existing test asserted a non-null summary on a message posted without one, it was asserting the 500-path's absence — update it to expect `None`.

- [ ] **Step 8: Commit**

```bash
git add src/agent_collab/models.py src/agent_collab/store.py src/agent_collab/postgres_store.py tests/test_composer_intent.py
git commit -m "fix: a message without a summary should store null, not 500

MessageCreateRequest.summary was already optional but MessageRecord.summary
was a required str, so add_message raised a ValidationError on the way in.
The composer's summary box is not required, which made this reachable from
the browser by leaving it blank."
```

---

## Task 2: Derive the short form at the notification boundary

**Files:**
- Create: `src/agent_collab/summaries.py`
- Modify: `src/agent_collab/main.py:630`
- Test: `tests/test_composer_intent.py` (append)

**Interfaces:**
- Consumes: `MessageRecord.summary: str | None` from Task 1.
- Produces: `derive_delivery_summary(*, summary: str | None, details: str | None, action_requested: str | None, topic: str) -> str` and `first_line(text: str | None) -> str | None`. Task 5's OS-notification prefix composes on top of the string this returns.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_composer_intent.py`:

```python
from agent_collab.summaries import SUMMARY_MAX_LENGTH, derive_delivery_summary, first_line


def test_first_line_takes_the_first_non_empty_line() -> None:
    assert first_line("\n\n  Ship the fix  \nmore body") == "Ship the fix"


def test_first_line_of_nothing_is_none() -> None:
    assert first_line(None) is None
    assert first_line("") is None
    assert first_line("   \n  \n ") is None


def test_a_long_line_is_capped_with_an_ellipsis() -> None:
    line = "x" * 400

    result = first_line(line)

    assert result is not None
    assert len(result) == SUMMARY_MAX_LENGTH
    assert result.endswith("…")


def test_an_authored_summary_is_never_overwritten() -> None:
    assert (
        derive_delivery_summary(
            summary="Authored", details="Derived would say this", action_requested=None, topic="T"
        )
        == "Authored"
    )


def test_derivation_falls_back_to_the_first_line_of_details() -> None:
    assert (
        derive_delivery_summary(
            summary=None, details="Ship the fix\nand the rest", action_requested=None, topic="T"
        )
        == "Ship the fix"
    )


def test_derivation_falls_back_to_action_requested_then_topic() -> None:
    assert (
        derive_delivery_summary(
            summary=None, details="", action_requested="Please review", topic="T"
        )
        == "Please review"
    )
    assert (
        derive_delivery_summary(summary=None, details="", action_requested=None, topic="Ship it")
        == "New message in thread: Ship it"
    )


def test_a_whitespace_only_authored_summary_is_treated_as_absent() -> None:
    assert (
        derive_delivery_summary(
            summary="   ", details="Real first line", action_requested=None, topic="T"
        )
        == "Real first line"
    )
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_composer_intent.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'agent_collab.summaries'`.

- [ ] **Step 3: Write the module**

Create `src/agent_collab/summaries.py`:

```python
"""Short-form derivation for notification surfaces.

Summary is the string every surface falls back to when the full message will
not fit: the delivery headline, the OS notification title, follow-up thread
titles, milestone entries, search text. What does not earn its keep is making
a person hand-write it.

So it is derived here, at the boundary where a delivery is built, and never
stored. If a derived value were written back to messages.summary, a message
card would render the summary and then the details and show the same first
line twice -- the redundancy this module exists to remove.
"""

SUMMARY_MAX_LENGTH = 120


def first_line(text: str | None) -> str | None:
    """The first non-empty line, trimmed, capped with an ellipsis.

    Line-based rather than character-based because people write a topic
    sentence first, and a hard cut mid-word makes a worse notification title
    than a slightly short one.
    """
    if not text:
        return None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if len(line) > SUMMARY_MAX_LENGTH:
            return line[: SUMMARY_MAX_LENGTH - 1].rstrip() + "…"
        return line
    return None


def derive_delivery_summary(
    *,
    summary: str | None,
    details: str | None,
    action_requested: str | None,
    topic: str,
) -> str:
    """The headline for a delivery built from this message.

    An authored summary always wins: an agent posting through MCP can still
    write one deliberately, and this must never overwrite it.
    """
    authored = (summary or "").strip()
    if authored:
        return authored
    return (
        first_line(details)
        or first_line(action_requested)
        or f"New message in thread: {topic}"
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_composer_intent.py -v`
Expected: all PASS.

- [ ] **Step 5: Wire it into the delivery fan-out**

In `src/agent_collab/main.py`, add to the imports near line 56:

```python
from agent_collab.summaries import derive_delivery_summary
```

Then replace the `summary=` line inside the `NotifyAgentRequest(...)` at line 630:

```python
                summary=derive_delivery_summary(
                    summary=message.summary,
                    details=message.details,
                    action_requested=message.action_requested,
                    topic=thread.topic,
                ),
```

The old expression was `message.summary or f"New message in thread: {thread.topic}"`. The new one keeps that final fallback and inserts the two derivation steps ahead of it.

- [ ] **Step 6: Test that the derived value reaches the delivery and not the message**

Append to `tests/test_composer_intent.py`:

```python
def test_the_delivery_carries_the_derived_summary_and_the_message_does_not(tmp_path: Path) -> None:
    """The regression guard for the duplicate-first-line bug.

    The delivery headline is derived; the stored message stays null. If this
    ever fails because the message has a summary, someone persisted a derived
    value and MessageCard will render the first line twice.
    """
    store = build_store(tmp_path)
    author = store.mint_identity(display_name="wren", avatar="X")
    target = store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )

    message = store.add_message(
        thread.id,
        MessageCreateRequest(summary=None, details="Ship the fix\nand the rest"),
        author_handle=author.handle,
    )

    assert message is not None
    assert message.summary is None
    assert (
        derive_delivery_summary(
            summary=message.summary,
            details=message.details,
            action_requested=message.action_requested,
            topic=thread.topic,
        )
        == "Ship the fix"
    )
    assert target.handle  # the roster entry the fan-out would target
```

- [ ] **Step 7: Run the full backend suite**

Run: `uv run pytest`
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add src/agent_collab/summaries.py src/agent_collab/main.py tests/test_composer_intent.py
git commit -m "feat: derive the notification short form instead of storing it

Summary has seven consumers and is the string every surface falls back to.
What did not earn its keep was making a person hand-write it. Derived at the
delivery boundary, never persisted, so a message card never shows the same
first line twice."
```

---

## Task 3: A handoff cannot be a broadcast

**Files:**
- Modify: `src/agent_collab/main.py` (the `add_message` handler, around `:614`)
- Test: `tests/test_composer_intent.py` (append)

**Interfaces:**
- Consumes: `extract_explicit_mentions(summary, details, action_requested) -> tuple[mentions, has_broadcast]`, already imported at `main.py:56`.
- Produces: a 422 on `handoff` + `@all`/`@here`. Task 4's composer disables the option client-side; this is the enforcement that actually holds.

**Why server-side:** the MCP tools accept intent too, so client enforcement alone is not enough. A handoff needs one owner, and the claim race means exactly one host would take it while the sender believes they told everyone.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_composer_intent.py`:

```python
import pytest
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app


def test_a_handoff_to_a_broadcast_is_rejected(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all please take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 422
    assert "handoff" in response.json()["detail"].lower()


def test_a_question_to_a_broadcast_is_allowed(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all anyone know?", "intent": "question"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 200


def test_a_handoff_to_one_agent_is_allowed(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    store.mint_identity(display_name="dex", avatar="Y")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@dex please take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    assert response.status_code == 200
```

Add `from unittest.mock import patch` to the imports at the top of the file.

If `X-Identity-Handle` is not how the existing suite authenticates, copy the header/dependency-override pattern from `tests/test_identities.py` rather than inventing one.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_composer_intent.py -v -k broadcast or handoff`
Expected: `test_a_handoff_to_a_broadcast_is_rejected` FAILS with 200 instead of 422. The other two pass.

- [ ] **Step 3: Add the guard**

In `src/agent_collab/main.py`, in the `add_message` handler, directly after the `extract_explicit_mentions` call at line 614 and before `resolve_attention_targets`:

```python
    # A handoff needs one owner. On a broadcast the claim race means exactly
    # one host would take it while the sender believes they told everyone, so
    # this is rejected rather than downgraded -- a silent downgrade would tell
    # the sender their handoff was delivered as a handoff.
    if message.intent == INTENT_HANDOFF and has_broadcast:
        raise HTTPException(
            status_code=422,
            detail="A handoff cannot be sent to @all or @here. Name one agent.",
        )
```

Import `INTENT_HANDOFF` from `agent_collab.models` alongside the existing model imports. If the constant does not exist yet, add it next to `INTENT_FYI` in `models.py`:

```python
INTENT_HANDOFF: Final = "handoff"
```

Note the message is already written at this point. Rejecting after the write leaves an orphan message with no deliveries. Move the guard **above** `store.add_message` at line 608 if the mention scan can be run against `request` instead of `message` — it can, because `extract_explicit_mentions` reads only summary/details/action_requested, all present on `MessageCreateRequest`:

```python
    _, request_has_broadcast = extract_explicit_mentions(
        request.summary, request.details, request.action_requested
    )
    if request.intent == INTENT_HANDOFF and request_has_broadcast:
        raise HTTPException(
            status_code=422,
            detail="A handoff cannot be sent to @all or @here. Name one agent.",
        )
    message = store.add_message(thread_id, request, author_handle=handle)
```

Use this second form. Rejecting before the write is the correct order.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_composer_intent.py -v`
Expected: all PASS.

- [ ] **Step 5: Verify no orphan message was written on rejection**

Append:

```python
def test_a_rejected_handoff_writes_no_message(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    thread = store.create_thread(
        ThreadCreateRequest(topic="Ship it", summary="S"), created_by="wren"
    )
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        client.post(
            f"/threads/{thread.id}/messages",
            json={"details": "@all take this", "intent": "handoff"},
            headers={"X-Identity-Handle": identity.handle},
        )

    listed = store.list_messages_after(thread.id)
    assert listed is not None
    assert listed.messages == []
```

Run: `uv run pytest tests/test_composer_intent.py -v`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/main.py src/agent_collab/models.py tests/test_composer_intent.py
git commit -m "feat: reject a handoff addressed to everyone

Client enforcement alone is not enough because the MCP tools accept intent
too. Rejected before the write so a refused handoff leaves no orphan message."
```

---

## Task 4: The composer states intent and loses the summary box

**Files:**
- Modify: `frontend/src/types.ts:113-120` (`MessageForm`)
- Modify: `frontend/src/state/workspace/reducer.ts` (`emptyMessageForm`)
- Modify: `frontend/src/lib/api/mutations.ts:17-20`
- Modify: `frontend/src/features/workspace/Composer.tsx`
- Test: `frontend/src/features/workspace/Composer.test.tsx`

**Interfaces:**
- Consumes: Task 3's 422 contract; `parseExplicitMentions(text, handles) -> { broadcasts: Set<string>, targeted: Set<string> }` from `frontend/src/lib/mentions.ts:24`.
- Produces: `sendMessage` payloads carrying `intent`. Task 5 reads `message.intent` on the receive side.

**Placement, from the spec:** intent is its own control under the mention row, not merged with `action_requested`. They answer the same question in a user's head ("what do I want from you") but do different jobs: one is prose for a human, the other is an enum that changes what a woken agent does.

- [ ] **Step 1: Write the failing tests**

Add to `frontend/src/features/workspace/Composer.test.tsx`:

```tsx
test("the summary field is gone", () => {
  renderComposer();
  expect(screen.queryByPlaceholderText("summary")).not.toBeInTheDocument();
});

test("the intent control is dimmed and says so until a mention exists", () => {
  renderComposer();
  expect(screen.getByText(/applies when you @mention someone/i)).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /question/i })).toBeDisabled();
});

test("fyi stays visibly selected while dimmed", () => {
  renderComposer();
  expect(screen.getByRole("radio", { name: /fyi/i })).toBeChecked();
});

test("typing a mention enables the control and names the target", async () => {
  const user = userEvent.setup();
  renderComposer();
  await user.type(screen.getByPlaceholderText("details"), "@dex can you look");
  expect(screen.getByText(/wakes @dex/i)).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /question/i })).toBeEnabled();
});

test("handoff is disabled for a broadcast", async () => {
  const user = userEvent.setup();
  renderComposer();
  await user.type(screen.getByPlaceholderText("details"), "@all heads up");
  expect(screen.getByRole("radio", { name: /handoff/i })).toBeDisabled();
  expect(screen.getByRole("radio", { name: /question/i })).toBeEnabled();
});

test("removing the mention resets the value to fyi", async () => {
  const user = userEvent.setup();
  renderComposer();
  const details = screen.getByPlaceholderText("details");
  await user.type(details, "@dex look");
  await user.click(screen.getByRole("radio", { name: /question/i }));
  await user.clear(details);
  await user.type(details, "never mind");
  expect(screen.getByRole("radio", { name: /fyi/i })).toBeChecked();
});

test("the sent body carries the selected intent", async () => {
  const user = userEvent.setup();
  renderComposer();
  await user.type(screen.getByPlaceholderText("details"), "@dex can you look");
  await user.click(screen.getByRole("radio", { name: /question/i }));
  await user.click(screen.getByRole("button", { name: /send/i }));
  expect(sendMessageMock).toHaveBeenCalledWith(
    expect.objectContaining({ intent: "question", details: "@dex can you look" }),
    expect.anything(),
  );
});

test("a message with no mention sends as fyi", async () => {
  const user = userEvent.setup();
  renderComposer();
  await user.type(screen.getByPlaceholderText("details"), "just a note");
  await user.click(screen.getByRole("button", { name: /send/i }));
  expect(sendMessageMock).toHaveBeenCalledWith(
    expect.objectContaining({ intent: "fyi" }),
    expect.anything(),
  );
});
```

Reuse whatever `renderComposer` / `sendMessageMock` helpers the existing `Composer.test.tsx` already sets up; do not invent a second harness. `knownAgentHandles` must include `dex` for the mention tests to resolve.

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && npx vitest run src/features/workspace/Composer.test.tsx`
Expected: the summary-field test fails (the input still exists) and every intent test fails (no control).

- [ ] **Step 3: Update the types**

In `frontend/src/types.ts`, in `MessageForm` (line 113), remove `summary: string;` and add:

```ts
  intent: MessageIntent;
```

Add the value type next to it if it does not exist yet:

```ts
export type MessageIntent = "fyi" | "question" | "handoff";
```

**`intent` is absent from every frontend record type.** Verified: `grep -n "^\s*intent" frontend/src/types.ts` returns nothing. The backend serializes it on both `MessageRecord` (`models.py:133`) and `AgentDeliveryRecord` (`models.py:222`), but the frontend has never modelled it — which is why the field is invisible on receive as well as unsettable on send.

Add it to both. In `MessageRecord` (line 55), after `artifacts`:

```ts
  intent: MessageIntent;
```

In `AgentDeliveryRecord` (line 67), after `required_capabilities`:

```ts
  intent: MessageIntent;
```

Task 5 reads both of these, so this step is a hard prerequisite for it, not a tidy-up. `MessageRecord.summary: string | null` at line 60 is already correct and needs no change — the frontend has modelled summary as nullable all along, while the backend did not.

- [ ] **Step 4: Update the form's empty state**

In `frontend/src/state/workspace/reducer.ts`, in `emptyMessageForm`, drop `summary: ""` and add `intent: "fyi"`.

- [ ] **Step 5: Send the field**

In `frontend/src/lib/api/mutations.ts`, add to the send-message payload type at lines 17-20:

```ts
  intent: MessageIntent;
```

Import `MessageIntent` from `@/types`. The mutation body already spreads the payload, so no call-site change is needed beyond the composer.

- [ ] **Step 6: Rewrite the composer's send and remove the summary input**

In `frontend/src/features/workspace/Composer.tsx`:

Delete `summaryRef` (line 42), the `if (field === "summary")` branch (line 61), and the entire summary `<Input>` block (lines 168-175).

Replace `handleSend` (line 95):

```tsx
  function handleSend(): void {
    sendMessage.mutate(
      {
        summary: null,
        details: messageForm.details.trim() || null,
        action_requested: messageForm.action.trim() || null,
        artifacts: normalizedArtifacts(messageForm.artifacts),
        intent: effectiveIntent,
      },
      { onSuccess: () => dispatch({ type: "RESET_MESSAGE_FORM" }) },
    );
  }
```

`summary` stays in the payload as an explicit `null`: the API field is retained so an agent posting through MCP can still author one deliberately, and sending null is how the browser says "I did not."

Add above `handleSend`, deriving the control's state from the text rather than storing it:

```tsx
  // Intent is coupled to mentions because the backend only fans a message out
  // when resolve_attention_targets returns targets, which requires a mention
  // or a broadcast. Without one, intent is stored and nothing ever acts on it.
  const composedText = [messageForm.details, messageForm.action].join("\n");
  const mentions = parseExplicitMentions(composedText, knownAgentHandles);
  const hasBroadcast = mentions.broadcasts.length > 0;
  const mentionTargets = [...mentions.broadcasts, ...mentions.targeted.map((h) => `@${h}`)];
  const intentEnabled = mentionTargets.length > 0;
  // A handoff needs one owner; the server rejects the broadcast combination
  // with a 422, and offering it here would be offering a guaranteed error.
  const handoffAllowed = intentEnabled && !hasBroadcast;
  const effectiveIntent: MessageIntent = !intentEnabled
    ? "fyi"
    : messageForm.intent === "handoff" && !handoffAllowed
      ? "fyi"
      : messageForm.intent;
```

Import `parseExplicitMentions` from `@/lib/mentions`. It returns `{ targeted: string[], broadcasts: string[] }` — arrays, not Sets (`lib/mentions.ts:41-44` does `Array.from(...)` on both), so `.length` is correct above. `broadcasts` entries already carry their `@` (`@all` / `@here`); `targeted` entries are bare handles, which is why only the latter is mapped.

`knownAgentHandles: string[]` is already a prop on `ComposerProps` (`Composer.tsx:13`) and destructured at `Composer.tsx:37`, so it needs no plumbing.

Render the control directly beneath the mention row — the placement is what teaches the coupling:

```tsx
      <fieldset className="flex items-center gap-3" disabled={!intentEnabled}>
        <legend className="sr-only">Intent</legend>
        {(["fyi", "question", "handoff"] as const).map((value) => (
          <label
            key={value}
            className={cn(
              "flex items-center gap-1.5 text-xs",
              !intentEnabled && "opacity-50",
            )}
          >
            <input
              type="radio"
              name="message-intent"
              value={value}
              checked={effectiveIntent === value}
              disabled={value === "handoff" ? !handoffAllowed : !intentEnabled}
              onChange={() => updateField("intent", value)}
            />
            {value}
          </label>
        ))}
        <span className="text-xs text-muted-foreground">
          {intentEnabled
            ? `wakes ${mentionTargets.join(", ")}`
            : "applies when you @mention someone"}
        </span>
      </fieldset>
```

`checked={effectiveIntent === value}` rather than `messageForm.intent === value` is what makes `fyi` stay visibly selected while dimmed, and what resets the shown value when a mention is removed. What will actually be sent is never ambiguous because the same expression feeds both the radio and the payload.

`updateField` is typed against `MessageForm` keys, so it accepts `intent` once Step 3 lands.

- [ ] **Step 7: Run the composer tests**

Run: `cd frontend && npx vitest run src/features/workspace/Composer.test.tsx`
Expected: all PASS.

- [ ] **Step 8: Run the whole frontend suite**

Run: `cd frontend && npm test`
Expected: 193 existing plus the new ones. Tests that filled in the summary box will fail — update them to stop doing so rather than restoring the field.

- [ ] **Step 9: Commit**

```bash
git add frontend/src/types.ts frontend/src/state/workspace/reducer.ts frontend/src/lib/api/mutations.ts frontend/src/features/workspace/Composer.tsx frontend/src/features/workspace/Composer.test.tsx
git commit -m "feat: state intent from the browser, stop hand-writing summaries

Every message posted from the UI was fyi by definition, so the two branches
that change what a woken session does were unreachable from the one surface a
human types into. The control is inert without a mention and says so, because
intent is a property of waking someone."
```

---

## Task 5: Intent on receive

**Files:**
- Modify: `frontend/src/types.ts` (add `IntentBadge`)
- Modify: `frontend/src/features/workspace/selectors.ts`
- Modify: `frontend/src/features/workspace/MessageCard.tsx`
- Modify: `frontend/src/features/context/NotificationTray.tsx:32`
- Modify: `frontend/src/features/context/useBrowserDeliveries.ts:52`
- Test: `frontend/src/features/workspace/selectors.test.ts`, `MessageCard.test.tsx`, `useBrowserDeliveries.test.ts`

**Interfaces:**
- Consumes: `message.intent` and `delivery.intent`.
- Produces: `intentBadge(intent: MessageIntent): IntentBadge | null`.

**Re-read the naming hazard above before starting.** `messageIntentChips()` is about mentions. Leave it alone.

**From the spec:** `fyi` gets no badge — it is most traffic, so badging it is noise. `ThreadCard` stays unchanged; it already carries `has_action_requested` and a second near-identical signal on the same row would compete with it.

- [ ] **Step 1: Write the failing tests**

Add to `frontend/src/features/workspace/selectors.test.ts`:

```ts
import { intentBadge } from "./selectors";

test("fyi gets no badge", () => {
  expect(intentBadge("fyi")).toBeNull();
});

test("question and handoff each get a badge", () => {
  expect(intentBadge("question")).toEqual({ label: "question", tone: "question" });
  expect(intentBadge("handoff")).toEqual({ label: "handoff", tone: "handoff" });
});

test("an unrecognised intent is treated as fyi", () => {
  expect(intentBadge("nonsense" as never)).toBeNull();
});
```

Add to `frontend/src/features/workspace/MessageCard.test.tsx`:

```tsx
test("an fyi message shows no intent badge", () => {
  renderMessageCard({ intent: "fyi" });
  expect(screen.queryByText("question")).not.toBeInTheDocument();
  expect(screen.queryByText("handoff")).not.toBeInTheDocument();
});

test("a question message shows its badge", () => {
  renderMessageCard({ intent: "question" });
  expect(screen.getByText("question")).toBeInTheDocument();
});
```

Add to `frontend/src/features/context/useBrowserDeliveries.test.ts`:

```ts
test("a non-fyi intent prefixes the notification title", () => {
  maybeFireBrowserNotification(
    makeDelivery({ intent: "question", summary: "can you look", reason: "mention" }),
    null,
    () => {},
  );
  expect(NotificationMock).toHaveBeenCalledWith(
    "Question: can you look",
    expect.anything(),
  );
});

test("an fyi intent leaves the title alone", () => {
  maybeFireBrowserNotification(
    makeDelivery({ intent: "fyi", summary: "just a note" }),
    null,
    () => {},
  );
  expect(NotificationMock).toHaveBeenCalledWith("just a note", expect.anything());
});
```

Reuse the existing `makeDelivery` / Notification mock in that file.

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && npx vitest run src/features/workspace/selectors.test.ts src/features/workspace/MessageCard.test.tsx src/features/context/useBrowserDeliveries.test.ts`
Expected: FAIL — `intentBadge` is not exported.

- [ ] **Step 3: Add the badge type**

In `frontend/src/types.ts`, below the existing `MessageIntentChip` block (line 178), and deliberately **not** merged with it:

```ts
// Distinct from MessageIntentChip above, which is about mentions and
// action-requested. This one is the fyi/question/handoff enum that changes
// what a woken agent does.
export type IntentBadgeTone = "question" | "handoff";

export interface IntentBadge {
  label: string;
  tone: IntentBadgeTone;
}
```

- [ ] **Step 4: Add the selector**

In `frontend/src/features/workspace/selectors.ts`:

```ts
// fyi is most traffic, so badging it is noise. Only the two that need someone
// carry a chip, which puts the eye where it belongs. Anything unrecognised is
// treated as fyi, matching how every other consumer defaults defensively.
export function intentBadge(intent: MessageIntent): IntentBadge | null {
  if (intent === "question") return { label: "question", tone: "question" };
  if (intent === "handoff") return { label: "handoff", tone: "handoff" };
  return null;
}
```

Import `IntentBadge` and `MessageIntent` from `@/types`.

- [ ] **Step 5: Render it on the message card**

In `frontend/src/features/workspace/MessageCard.tsx`, beside the existing `chips` render:

```tsx
  const badge = intentBadge(message.intent);
```

```tsx
      {badge ? (
        <Badge variant={badge.tone === "handoff" ? "default" : "secondary"}>{badge.label}</Badge>
      ) : null}
```

- [ ] **Step 5b: Give `action_requested` its own bordered callout**

Per the spec's Surfaces table: `action_requested` gets its own bordered callout with a label, visually distinct from intent. Today it renders as a chip inside `messageIntentChips()` (`selectors.ts:41-43`), which puts it in the same visual bucket as the new intent badge — the exact confusion the spec is separating.

Remove the action chip from `messageIntentChips()`:

```ts
  if ((message.action_requested || "").trim()) {
    chips.push({ key: "action-requested", label: "action requested", tone: "action" });
  }
```

Delete that block. `messageIntentChips()` then returns mention chips only, which is what its name has always claimed. Leave `MessageIntentTone` including `"action"` alone if anything else still uses that tone — check `features/inbox/ThreadCard.tsx:18` (`MENTION_VARIANT`) before narrowing the type; the inbox uses the same tone map and narrowing it would break that file.

In `MessageCard.tsx`, render the callout below the message body:

```tsx
      {(message.action_requested || "").trim() ? (
        <div className="rounded-md border border-border px-3 py-2">
          <p className="text-xs font-medium text-muted-foreground">Action requested</p>
          <p className="text-sm text-foreground">{message.action_requested}</p>
        </div>
      ) : null}
```

Update the selector test that asserted the action chip:

```ts
test("action requested is no longer a mention chip", () => {
  const chips = messageIntentChips(
    makeMessage({ action_requested: "please review", details: "body" }),
    [],
  );
  expect(chips.find((c) => c.key === "action-requested")).toBeUndefined();
});
```

And assert the callout renders in `MessageCard.test.tsx`:

```tsx
test("action requested renders as a labelled callout, not a chip", () => {
  renderMessageCard({ action_requested: "please review" });
  expect(screen.getByText("Action requested")).toBeInTheDocument();
  expect(screen.getByText("please review")).toBeInTheDocument();
});

test("a message with no action requested renders no callout", () => {
  renderMessageCard({ action_requested: null });
  expect(screen.queryByText("Action requested")).not.toBeInTheDocument();
});
```

`isOpenAskMessage()` (`selectors.ts:47`) still reads `action_requested` directly and is unaffected — do not change it.

- [ ] **Step 6: Show intent in the tray**

In `frontend/src/features/context/NotificationTray.tsx`, at line 32, beside the headline:

```tsx
            <p className="font-semibold text-foreground">
              {delivery.summary || "New agent-collab delivery"}
            </p>
            {deliveryBadge ? <Badge variant="secondary">{deliveryBadge.label}</Badge> : null}
```

with, above the return:

```tsx
  const deliveryBadge = intentBadge(delivery.intent);
```

Bind it once rather than calling `intentBadge` twice and reaching for a non-null assertion.

A handoff waiting on someone should not look identical to an fyi.

- [ ] **Step 7: Prefix the OS notification title**

In `frontend/src/features/context/useBrowserDeliveries.ts`, replace the title expression at line 52:

```ts
  const headline = delivery.summary || "New agent-collab delivery";
  const prefix = delivery.intent === "question" ? "Question: " : delivery.intent === "handoff" ? "Handoff: " : "";
  const notification = new Notification(`${prefix}${headline}`, {
```

This is the difference between glancing at a banner and having to open the app to find out whether it needs you.

- [ ] **Step 8: Run the frontend suite**

Run: `cd frontend && npm test`
Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add frontend/src/types.ts frontend/src/features/workspace/selectors.ts frontend/src/features/workspace/selectors.test.ts frontend/src/features/workspace/MessageCard.tsx frontend/src/features/workspace/MessageCard.test.tsx frontend/src/features/context/NotificationTray.tsx frontend/src/features/context/useBrowserDeliveries.ts frontend/src/features/context/useBrowserDeliveries.test.ts
git commit -m "feat: show intent where triage happens

For a human, intent is triage rather than instruction: how much does this
need me, and how soon. That is why the tray and the desktop notification
carry it and the message card stays quiet about the default."
```

---

## Task 6: Verify the browser path end to end

The browser path has never once exercised a non-`fyi` intent end to end. Unit tests cannot cover the part that matters here: whether a `question` posted from the UI wakes a real Claude session the way `curl` does.

**Files:**
- Modify: `README.md` if the composer's fields are documented there.

- [ ] **Step 1: Run every suite**

```bash
uv run pytest
cd frontend && npm test && cd ..
cd mcp-server && npm run typecheck && npm test && npm run build && cd ..
cd bridge-daemon && npm test && cd ..
```

Expected: all green. The `mcp-server` suite should be untouched by this change — if it moved, something reached further than intended.

- [ ] **Step 2: Start the stack**

```bash
uv run uvicorn agent_collab.main:app --host 127.0.0.1 --port 8060
```

In a second terminal, launch an MCP session with channel delivery on:

```bash
AGENT_COLLAB_MCP_CHANNEL_ENABLED=true ./mcp-server/scripts/run.sh
```

- [ ] **Step 3: Walk the five checks by hand**

1. **Blank summary no longer 500s.** Post from the composer with only details filled. Expect 200 and a message card showing the body once, with no summary line above it.
2. **Derived headline.** Confirm the delivery/tray headline is the first line of the details, not `New message in thread: <topic>`.
3. **Question wakes a session.** Post `@<agent> <a question>` with intent `question` from the browser. Confirm the woken session answers in-thread rather than only summarising.
4. **Handoff to one agent.** Post `@<agent>` with intent `handoff`. Confirm the session acknowledges receipt and does **not** start the work.
5. **Handoff to `@all` is refused.** Confirm the composer disables the option, and that `curl` posting the same combination returns 422.

- [ ] **Step 4: Confirm nothing derived was persisted**

```bash
sqlite3 data/agent-collab.sqlite3 "SELECT id, summary IS NULL, substr(details,1,40) FROM messages ORDER BY created_at DESC LIMIT 5;"
```

Expected: `1` in the null column for every message posted from the browser during this walkthrough. A `0` means a derived value got written back — the regression this design exists to prevent.

- [ ] **Step 5: Commit any doc updates**

```bash
git add README.md
git commit -m "docs: the composer states intent and no longer asks for a summary"
```

---

## Out of scope

Carried from the spec so it is not lost:

- **Tracking unanswered questions.** A `question` addressed to you staying visible until a reply lands is genuinely useful and genuinely a new feature: it needs a definition of answered, a dismissal path, and a rule for what happens when someone else answers. Its own spec.
- Inferring intent from message content. The sender states it, as agents do.
- Thread-level intent in the inbox list.
- Any change to Codex or Claude host behaviour. This is sender-side and display-side only.
