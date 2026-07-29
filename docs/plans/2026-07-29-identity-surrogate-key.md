# Identity As A Surrogate Key — Implementation Plan (1 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every routing decision in agent-collab off the display name and onto an opaque, server-issued identity handle, with no change in observable behaviour.

**Architecture:** A new `identities` table holds an opaque handle plus a mutable display name and avatar. Five routing tables rename `agent_name` to `agent_handle`; two display tables keep their existing snapshot columns and gain a handle beside them. The wire changes with no aliasing — `/agents/{name}/…` becomes `/identities/{handle}/…` and `X-Agent-Name` becomes `X-Identity-Handle` — and all three in-repo clients move in the same plan. Names still come from `AGENT_COLLAB_MCP_AGENT_NAME`; they simply resolve to a handle at startup. Self-naming is plan 2.

**Tech Stack:** Python 3.12, FastAPI, pydantic, sqlite3, psycopg (Postgres), pytest, uv. TypeScript 5.9, MCP SDK 1.18, vitest, Node 22. React frontend.

## Global Constraints

- **Spec:** `docs/specs/2026-07-29-a-name-you-choose-design.md`. Every decision here traces to it.
- **Handle format:** `agt_` followed by exactly 16 lowercase hex characters.
- **Display names:** normalized to lowercase, must match `^[\w-]+$`, and may not be `all`, `here`, or `system`.
- **Both stores stay in lockstep.** `tests/test_store_protocol.py` asserts name-level conformance between `CollaborationStoreProtocol`, `CollaborationStore`, and `PostgresCollaborationStore`. A method added to one and not the other fails there.
- **Postgres is never exercised in tests** — its SQL is verified by reading, per the docstring in `tests/test_store_protocol.py`. Mirror the SQLite logic exactly.
- **`CHANNEL_INSTRUCTIONS` in `ts-sdk-repro/src/channel.ts` must stay byte-identical.** A golden test pins it. This plan does not touch it.
- **Commits are conventional.** `.github/workflows/pr-title-lint.yml` enforces the PR title; keep commit subjects in the same form (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`).
- **Run the backend suite with `uv run pytest`** from the repo root. TS adapter: `npm test` in `ts-sdk-repro/`. Frontend: `npm test` in `frontend/`.
- **Back up `data/` before Task 4.** The migration rewrites rows and has no reverse.

## File Structure

**Created**
- `tests/test_identity.py` — unit tests for handle minting and name validation.
- `tests/test_identities.py` — store and API tests for the identity lifecycle.

**Modified**
- `src/agent_collab/identity.py` — currently 5 lines holding `_normalize_author`. Becomes the home for handle minting and display-name validation. Correct owner; no new module needed.
- `src/agent_collab/models.py` — `IdentityRecord`, `ClaimIdentityRequest`, `MintIdentityRequest`.
- `src/agent_collab/store.py` — schema, migration, identity methods, protocol.
- `src/agent_collab/postgres_store.py` — mirror of the above.
- `src/agent_collab/mentions.py` — resolution returns handles.
- `src/agent_collab/security.py` — reads `X-Identity-Handle`.
- `src/agent_collab/main.py` — routes.
- `tests/test_threads.py` — headers and paths (mechanical).
- `ts-sdk-repro/src/{config,api,helpers,register-*,heartbeat,delivery-consumer,claude-code*,codex-rpc*}.ts`
- `frontend/src/App.tsx` and the identity-consuming features.
- `bridge-daemon/src/` — handle-bearing calls.

---

### Task 1: Identity primitives

**Files:**
- Modify: `src/agent_collab/identity.py`
- Test: `tests/test_identity.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `new_handle() -> str`, `normalize_display_name(value: str) -> str`, `InvalidDisplayNameError(ValueError)`, `RESERVED_DISPLAY_NAMES: frozenset[str]`, `DISPLAY_NAME_PATTERN: re.Pattern[str]`. Every later task uses these.

- [ ] **Step 1: Write the failing tests**

Create `tests/test_identity.py`:

```python
import re

import pytest

from agent_collab.identity import (
    DISPLAY_NAME_PATTERN,
    InvalidDisplayNameError,
    new_handle,
    normalize_display_name,
)


def test_new_handle_has_the_documented_shape() -> None:
    handle = new_handle()
    assert re.fullmatch(r"agt_[0-9a-f]{16}", handle), handle


def test_new_handle_is_unique_across_calls() -> None:
    handles = {new_handle() for _ in range(1000)}
    assert len(handles) == 1000


def test_display_name_is_lowercased_and_stripped() -> None:
    assert normalize_display_name("  WrEn  ") == "wren"


def test_display_name_allows_word_characters_and_hyphens() -> None:
    assert normalize_display_name("quiet-heron_2") == "quiet-heron_2"


@pytest.mark.parametrize("value", ["", "   ", "wren!", "two words", "wren@host", "🪡"])
def test_display_name_rejects_anything_the_mention_grammar_cannot_match(value: str) -> None:
    with pytest.raises(InvalidDisplayNameError):
        normalize_display_name(value)


@pytest.mark.parametrize("value", ["all", "here", "system", "ALL", " Here "])
def test_display_name_rejects_reserved_handles(value: str) -> None:
    with pytest.raises(InvalidDisplayNameError):
        normalize_display_name(value)


def test_an_avatar_keeps_emoji_and_short_initials() -> None:
    from agent_collab.identity import normalize_avatar

    assert normalize_avatar("🪡") == "🪡"
    assert normalize_avatar("DX") == "DX"


def test_an_avatar_is_stripped_of_control_characters_and_truncated() -> None:
    from agent_collab.identity import normalize_avatar

    assert normalize_avatar("A\x00B") == "AB"
    assert len(normalize_avatar("abcdefghijkl")) == 8


def test_an_empty_avatar_becomes_none() -> None:
    from agent_collab.identity import normalize_avatar

    assert normalize_avatar("   ") is None
    assert normalize_avatar(None) is None


def test_the_naming_grammar_is_the_mention_grammar() -> None:
    # mentions.py matches @([\w-]+)\b. A name this pattern rejects is a name
    # nobody could ever mention, so the two must not drift apart.
    from agent_collab.mentions import MENTION_PATTERN

    assert MENTION_PATTERN.pattern == r"@([\w-]+)\b"
    assert DISPLAY_NAME_PATTERN.pattern == r"[\w-]+"
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `uv run pytest tests/test_identity.py -v`
Expected: FAIL with `ImportError: cannot import name 'DISPLAY_NAME_PATTERN' from 'agent_collab.identity'`

- [ ] **Step 3: Write the implementation**

Replace the contents of `src/agent_collab/identity.py` with:

```python
import re
import secrets

# The mention grammar is the naming grammar. mentions.py matches @([\w-]+)\b, so
# a name that fails this pattern is a name nobody can address. Enforced here, at
# the only point where a name enters the system.
DISPLAY_NAME_PATTERN = re.compile(r"[\w-]+")

# `all` and `here` are BROADCAST_HANDLES in mentions.py; `system` is excluded
# from attention routing there. An identity holding one of these would be
# unreachable in a way that looks like a routing bug.
RESERVED_DISPLAY_NAMES = frozenset({"all", "here", "system"})

HANDLE_PREFIX = "agt_"
HANDLE_HEX_LENGTH = 16


class InvalidDisplayNameError(ValueError):
    """A display name that could never be mentioned, or that is reserved."""


def new_handle() -> str:
    return HANDLE_PREFIX + secrets.token_hex(HANDLE_HEX_LENGTH // 2)


def normalize_display_name(value: str) -> str:
    normalized = value.strip().lower()
    if not normalized:
        raise InvalidDisplayNameError("A display name must be a non-empty string.")
    if not DISPLAY_NAME_PATTERN.fullmatch(normalized):
        raise InvalidDisplayNameError(
            f"{normalized!r} cannot be mentioned. A display name may contain only "
            "letters, digits, underscores, and hyphens."
        )
    if normalized in RESERVED_DISPLAY_NAMES:
        raise InvalidDisplayNameError(
            f"{normalized!r} is reserved. Reserved names: "
            f"{', '.join(sorted(RESERVED_DISPLAY_NAMES))}."
        )
    return normalized


AVATAR_MAX_LENGTH = 8
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]+")


def normalize_avatar(value: str | None) -> str | None:
    """Strip and bound an avatar rather than rejecting it.

    Same posture as the meta sanitiser in ts-sdk-repro/src/channel.ts: a mangled
    avatar is still an avatar, and losing a character costs less than refusing
    the whole identity. Eight characters is generous enough for a multi-codepoint
    emoji and short enough to stay a badge.
    """
    if value is None:
        return None
    cleaned = _CONTROL_CHARACTERS.sub("", value).strip()[:AVATAR_MAX_LENGTH]
    return cleaned or None


def _normalize_author(author: str) -> str:
    normalized = author.strip().lower()
    if not normalized:
        raise ValueError("author must be a non-empty string")
    return normalized
```

- [ ] **Step 4: Run the tests and verify they pass**

Run: `uv run pytest tests/test_identity.py -v`
Expected: PASS, 11 tests.

- [ ] **Step 5: Confirm nothing else broke**

Run: `uv run pytest`
Expected: PASS. `_normalize_author` is unchanged and `tests/test_threads.py:11` imports it.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/identity.py tests/test_identity.py
git commit -m "feat: add identity handle minting and display name validation"
```

---

### Task 2: The identities table and SQLite store methods

**Files:**
- Modify: `src/agent_collab/models.py`
- Modify: `src/agent_collab/store.py`
- Test: `tests/test_identities.py`

**Interfaces:**
- Consumes: `new_handle`, `normalize_display_name`, `InvalidDisplayNameError` from Task 1.
- Produces: `IdentityRecord` (pydantic), and on `CollaborationStore`:
  - `mint_identity(*, display_name: str | None = None, avatar: str | None = None, provisional: bool = False) -> IdentityRecord`
  - `get_identity(handle: str) -> IdentityRecord | None`
  - `get_identity_by_display_name(display_name: str) -> IdentityRecord | None`
  - `list_identities() -> list[IdentityRecord]`
  - `claim_display_name(handle: str, *, display_name: str, avatar: str | None) -> IdentityRecord`
  - `DisplayNameTakenError(Exception)` with attribute `holder: IdentityRecord`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_identities.py`:

```python
from pathlib import Path

import pytest

from agent_collab.identity import InvalidDisplayNameError
from agent_collab.store import CollaborationStore, DisplayNameTakenError


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def test_minting_without_a_name_produces_a_provisional_identity(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    assert identity.handle.startswith("agt_")
    assert identity.provisional is True
    assert identity.display_name


def test_minting_with_a_name_holds_that_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="Wren", avatar="🪡")
    assert identity.display_name == "wren"
    assert identity.avatar == "🪡"
    assert identity.provisional is False
    assert store.get_identity_by_display_name("wren").handle == identity.handle


def test_a_second_identity_cannot_hold_a_taken_name(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")
    second = store.mint_identity(provisional=True)
    with pytest.raises(DisplayNameTakenError) as excinfo:
        store.claim_display_name(second.handle, display_name="wren", avatar=None)
    assert excinfo.value.holder.handle == first.handle


def test_claiming_your_own_name_is_a_no_op(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="🪡")
    again = store.claim_display_name(identity.handle, display_name="wren", avatar="🪡")
    assert again.handle == identity.handle
    assert again.display_name == "wren"


def test_claiming_a_free_name_renames_in_place_and_keeps_the_handle(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="🪡")
    renamed = store.claim_display_name(identity.handle, display_name="mira", avatar="🔍")
    assert renamed.handle == identity.handle
    assert renamed.display_name == "mira"
    assert renamed.avatar == "🔍"
    assert renamed.provisional is False
    assert renamed.renamed_at is not None
    assert store.get_identity_by_display_name("wren") is None


def test_claiming_clears_the_provisional_flag(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    claimed = store.claim_display_name(identity.handle, display_name="wren", avatar="🪡")
    assert claimed.provisional is False


def test_an_unmentionable_name_is_refused(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    with pytest.raises(InvalidDisplayNameError):
        store.claim_display_name(identity.handle, display_name="wren!", avatar=None)


def test_list_identities_returns_everything_minted(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    store.mint_identity(display_name="wren")
    store.mint_identity(display_name="dex")
    assert {identity.display_name for identity in store.list_identities()} == {"wren", "dex"}
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `uv run pytest tests/test_identities.py -v`
Expected: FAIL with `ImportError: cannot import name 'DisplayNameTakenError'`

- [ ] **Step 3: Add the model**

In `src/agent_collab/models.py`, alongside the other records:

```python
class IdentityRecord(BaseModel):
    handle: str
    display_name: str
    avatar: str | None = None
    provisional: bool = False
    created_at: str
    renamed_at: str | None = None
    last_seen_slot: str | None = None
```

- [ ] **Step 4: Add the table**

In `src/agent_collab/store.py`, inside the `executescript` block in `_initialize`, after the `agent_attention` table:

```sql
                CREATE TABLE IF NOT EXISTS identities (
                    handle TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    avatar TEXT,
                    provisional INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    renamed_at TEXT,
                    last_seen_slot TEXT
                );
                CREATE UNIQUE INDEX IF NOT EXISTS identities_display_name
                ON identities(display_name);
```

The unique index is the "never auto-freed" rule. It is a constraint rather than
application logic so nothing can violate it by forgetting.

- [ ] **Step 5: Add the store methods**

In `src/agent_collab/store.py`, add the exception beside `ThreadAlreadyDecidedError`:

```python
class DisplayNameTakenError(Exception):
    """A display name is held by another identity."""

    def __init__(self, holder: "IdentityRecord") -> None:
        super().__init__(f"{holder.display_name!r} is held by {holder.handle}.")
        self.holder = holder
```

Add `IdentityRecord` to the `agent_collab.models` import block and add:

```python
from agent_collab.identity import new_handle, normalize_avatar, normalize_display_name
```

Then add these methods to `CollaborationStore`:

```python
    def _row_to_identity(self, row: sqlite3.Row) -> IdentityRecord:
        return IdentityRecord(
            handle=row["handle"],
            display_name=row["display_name"],
            avatar=row["avatar"],
            provisional=bool(row["provisional"]),
            created_at=row["created_at"],
            renamed_at=row["renamed_at"],
            last_seen_slot=row["last_seen_slot"],
        )

    def mint_identity(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> IdentityRecord:
        handle = new_handle()
        # A provisional identity still needs a name, because it is live and
        # addressable from the moment it is minted. Deriving it from the handle
        # guarantees uniqueness without a retry loop; plan 2 replaces this with
        # a pleasant proposed name.
        name = normalize_display_name(display_name) if display_name else f"agent-{handle[4:12]}"
        now = datetime.now(UTC).isoformat()
        with self._connect() as connection:
            existing = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?", (name,)
            ).fetchone()
            if existing is not None:
                raise DisplayNameTakenError(self._row_to_identity(existing))
            connection.execute(
                """
                INSERT INTO identities
                    (handle, display_name, avatar, provisional, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (handle, name, normalize_avatar(avatar), 1 if provisional else 0, now),
            )
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return self._row_to_identity(row)

    def get_identity(self, handle: str) -> IdentityRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return self._row_to_identity(row) if row is not None else None

    def get_identity_by_display_name(self, display_name: str) -> IdentityRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?",
                (display_name.strip().lower(),),
            ).fetchone()
        return self._row_to_identity(row) if row is not None else None

    def list_identities(self) -> list[IdentityRecord]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT * FROM identities ORDER BY created_at ASC"
            ).fetchall()
        return [self._row_to_identity(row) for row in rows]

    def claim_display_name(
        self,
        handle: str,
        *,
        display_name: str,
        avatar: str | None,
    ) -> IdentityRecord:
        name = normalize_display_name(display_name)
        now = datetime.now(UTC).isoformat()
        with self._connect() as connection:
            holder = connection.execute(
                "SELECT * FROM identities WHERE display_name = ?", (name,)
            ).fetchone()
            if holder is not None and holder["handle"] != handle:
                raise DisplayNameTakenError(self._row_to_identity(holder))
            connection.execute(
                """
                UPDATE identities
                SET display_name = ?,
                    avatar = COALESCE(?, avatar),
                    provisional = 0,
                    renamed_at = ?
                WHERE handle = ?
                """,
                (name, normalize_avatar(avatar), now, handle),
            )
            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (handle,)
            ).fetchone()
        return self._row_to_identity(row)
```

- [ ] **Step 6: Run the tests and verify they pass**

Run: `uv run pytest tests/test_identities.py -v`
Expected: PASS, 8 tests.

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab/models.py src/agent_collab/store.py tests/test_identities.py
git commit -m "feat: add identities table and sqlite identity store methods"
```

---

### Task 3: Mirror the identity methods on Postgres and the protocol

**Files:**
- Modify: `src/agent_collab/store.py` (the `CollaborationStoreProtocol` block, lines 51-145)
- Modify: `src/agent_collab/postgres_store.py`
- Test: `tests/test_store_protocol.py`

**Interfaces:**
- Consumes: `IdentityRecord` and the six method signatures from Task 2.
- Produces: the same six methods on `PostgresCollaborationStore` and on the protocol.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_store_protocol.py`:

```python
def test_the_protocol_declares_the_identity_methods() -> None:
    names = protocol_method_names()
    for method in (
        "mint_identity",
        "get_identity",
        "get_identity_by_display_name",
        "list_identities",
        "claim_display_name",
    ):
        assert method in names, method
```

- [ ] **Step 2: Run it and verify it fails**

Run: `uv run pytest tests/test_store_protocol.py -v`
Expected: FAIL on `assert 'mint_identity' in names`.

- [ ] **Step 3: Declare the methods on the protocol**

In `src/agent_collab/store.py`, inside `class CollaborationStoreProtocol`, after `known_agent_names`:

```python
    def mint_identity(
        self,
        *,
        display_name: str | None = None,
        avatar: str | None = None,
        provisional: bool = False,
    ) -> IdentityRecord: ...
    def get_identity(self, handle: str) -> IdentityRecord | None: ...
    def get_identity_by_display_name(self, display_name: str) -> IdentityRecord | None: ...
    def list_identities(self) -> list[IdentityRecord]: ...
    def claim_display_name(
        self,
        handle: str,
        *,
        display_name: str,
        avatar: str | None,
    ) -> IdentityRecord: ...
```

- [ ] **Step 4: Add the table to the Postgres schema**

In `src/agent_collab/postgres_store.py`, in `_initialize`:

```sql
                CREATE TABLE IF NOT EXISTS identities (
                    handle TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    avatar TEXT,
                    provisional BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL,
                    renamed_at TEXT,
                    last_seen_slot TEXT
                );
                CREATE UNIQUE INDEX IF NOT EXISTS identities_display_name
                ON identities(display_name);
```

- [ ] **Step 5: Implement the five methods on Postgres**

Mirror Task 2 exactly, with `%s` placeholders instead of `?` and a cursor
instead of a connection, following the surrounding style in the file. The
`INSERT` is:

```python
            cursor.execute(
                """
                INSERT INTO identities
                    (handle, display_name, avatar, provisional, created_at)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (handle, name, avatar, provisional, now),
            )
```

and `_row_to_identity` reads `bool(row["provisional"])` unchanged, since psycopg
returns a real boolean.

- [ ] **Step 6: Run the tests and verify they pass**

Run: `uv run pytest tests/test_store_protocol.py -v`
Expected: PASS.

Run: `uv run pytest`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab/store.py src/agent_collab/postgres_store.py tests/test_store_protocol.py
git commit -m "feat: mirror identity store methods on postgres and the protocol"
```

---

### Task 4: Migrate routing columns onto handles

**Files:**
- Modify: `src/agent_collab/store.py` (`_ensure_columns`, and `_initialize` for fresh databases)
- Modify: `src/agent_collab/postgres_store.py`
- Test: `tests/test_identity_migration.py` (create)

**Interfaces:**
- Consumes: `mint_identity` from Task 2.
- Produces: after this task, `presence`, `agent_hosts`, `thread_read_cursors`, `agent_deliveries`, and `agent_attention` have a column named `agent_handle` and no column named `agent_name`; `messages` has `author_handle`; `threads` has `last_message_author_handle`. Every store method that referenced `agent_name` in SQL now references `agent_handle`.

**Back up `data/` before running anything in this task.**

- [ ] **Step 1: Write the failing test**

Create `tests/test_identity_migration.py`:

```python
import sqlite3
from pathlib import Path

from agent_collab.store import CollaborationStore


def seed_pre_migration_database(db_path: Path) -> None:
    """Build a database in the shape that shipped before this plan."""
    connection = sqlite3.connect(db_path)
    connection.executescript(
        """
        CREATE TABLE threads (
            id TEXT PRIMARY KEY, topic TEXT NOT NULL, summary TEXT NOT NULL,
            created_by TEXT NOT NULL, repo TEXT, branch TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            latest_message_at TEXT, last_message_author TEXT,
            message_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, author TEXT NOT NULL,
            author_avatar TEXT, summary TEXT NOT NULL, details TEXT,
            artifacts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
        );
        CREATE TABLE presence (
            agent_name TEXT NOT NULL, client_type TEXT NOT NULL, avatar TEXT,
            current_repo TEXT, current_branch TEXT, last_seen_at TEXT NOT NULL,
            PRIMARY KEY(agent_name, client_type)
        );
        CREATE TABLE agent_hosts (
            agent_name TEXT NOT NULL, host_id TEXT NOT NULL,
            last_seen_at TEXT NOT NULL, PRIMARY KEY(agent_name, host_id)
        );
        CREATE TABLE thread_read_cursors (
            thread_id TEXT NOT NULL, agent_name TEXT NOT NULL,
            last_read_at TEXT NOT NULL, PRIMARY KEY(thread_id, agent_name)
        );
        CREATE TABLE agent_deliveries (
            id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, status TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE agent_attention (
            id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, created_at TEXT NOT NULL
        );

        INSERT INTO threads VALUES
            ('t1','Topic','Summary','wren',NULL,NULL,'[]','open',
             '2026-01-01','2026-01-01','2026-01-01','wren',1);
        INSERT INTO messages VALUES
            ('m1','t1','wren','🪡','Said a thing',NULL,'[]','2026-01-01');
        INSERT INTO presence VALUES ('wren','mcp','🪡',NULL,NULL,'2026-01-01');
        INSERT INTO agent_hosts VALUES ('wren','host-1','2026-01-01');
        INSERT INTO thread_read_cursors VALUES ('t1','dex','2026-01-01');
        INSERT INTO agent_deliveries VALUES ('d1','dex','pending','2026-01-01');
        INSERT INTO agent_attention VALUES ('a1','dex','2026-01-01');
        """
    )
    connection.commit()
    connection.close()


def column_names(db_path: Path, table: str) -> set[str]:
    connection = sqlite3.connect(db_path)
    try:
        return {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
    finally:
        connection.close()


def test_migration_renames_every_routing_column(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    for table in (
        "presence",
        "agent_hosts",
        "thread_read_cursors",
        "agent_deliveries",
        "agent_attention",
    ):
        columns = column_names(db_path, table)
        assert "agent_handle" in columns, table
        assert "agent_name" not in columns, table


def test_migration_adds_handles_beside_the_display_snapshots(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    message_columns = column_names(db_path, "messages")
    assert {"author", "author_avatar", "author_handle"} <= message_columns
    thread_columns = column_names(db_path, "threads")
    assert {"last_message_author", "last_message_author_handle"} <= thread_columns


def test_migration_mints_one_identity_per_pre_existing_name(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    store = CollaborationStore(db_path)

    assert {identity.display_name for identity in store.list_identities()} == {"wren", "dex"}
    for identity in store.list_identities():
        assert identity.handle.startswith("agt_")


def test_migration_rewrites_rows_to_the_right_handle(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    store = CollaborationStore(db_path)
    wren = store.get_identity_by_display_name("wren")
    dex = store.get_identity_by_display_name("dex")

    connection = sqlite3.connect(db_path)
    try:
        assert connection.execute("SELECT agent_handle FROM presence").fetchone()[0] == wren.handle
        assert connection.execute("SELECT agent_handle FROM agent_hosts").fetchone()[0] == wren.handle
        assert connection.execute(
            "SELECT agent_handle FROM thread_read_cursors"
        ).fetchone()[0] == dex.handle
        assert connection.execute(
            "SELECT agent_handle FROM agent_deliveries"
        ).fetchone()[0] == dex.handle
        assert connection.execute(
            "SELECT agent_handle FROM agent_attention"
        ).fetchone()[0] == dex.handle
        assert connection.execute("SELECT author_handle FROM messages").fetchone()[0] == wren.handle
        assert connection.execute(
            "SELECT last_message_author_handle FROM threads"
        ).fetchone()[0] == wren.handle
    finally:
        connection.close()


def test_the_display_snapshot_is_left_exactly_as_written(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)

    connection = sqlite3.connect(db_path)
    try:
        author, avatar = connection.execute(
            "SELECT author, author_avatar FROM messages WHERE id = 'm1'"
        ).fetchone()
    finally:
        connection.close()
    assert author == "wren"
    assert avatar == "🪡"


def test_migration_is_idempotent(tmp_path: Path) -> None:
    db_path = tmp_path / "agent-collab.sqlite3"
    seed_pre_migration_database(db_path)

    CollaborationStore(db_path)
    first = {i.handle for i in CollaborationStore(db_path).list_identities()}
    CollaborationStore(db_path)
    second = {i.handle for i in CollaborationStore(db_path).list_identities()}

    assert first == second
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `uv run pytest tests/test_identity_migration.py -v`
Expected: FAIL on `assert "agent_handle" in columns`.

- [ ] **Step 3: Write the migration**

In `src/agent_collab/store.py`, add this method to `CollaborationStore` and call
it from `_ensure_columns` as the final statement:

```python
    # Routing tables carry the handle; display tables carry a snapshot plus a
    # handle beside it. Guarded on column presence so reopening a migrated
    # database is a no-op.
    _ROUTING_TABLES = (
        "presence",
        "agent_hosts",
        "thread_read_cursors",
        "agent_deliveries",
        "agent_attention",
    )

    def _migrate_to_identity_handles(self, connection: sqlite3.Connection) -> None:
        def columns(table: str) -> set[str]:
            return {
                row["name"]
                for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
            }

        needs_routing = any("agent_name" in columns(table) for table in self._ROUTING_TABLES)
        message_columns = columns("messages")
        thread_columns = columns("threads")
        if (
            not needs_routing
            and "author_handle" in message_columns
            and "last_message_author_handle" in thread_columns
        ):
            return

        # Collect every name the old schema knows, before anything is renamed.
        names: set[str] = set()
        for table in self._ROUTING_TABLES:
            if "agent_name" in columns(table):
                names.update(
                    row[0].strip().lower()
                    for row in connection.execute(f"SELECT DISTINCT agent_name FROM {table}")
                    if row[0]
                )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT author FROM messages")
            if row[0]
        )
        names.update(
            row[0].strip().lower()
            for row in connection.execute("SELECT DISTINCT last_message_author FROM threads")
            if row[0]
        )
        names.discard("")

        handle_by_name: dict[str, str] = {}
        now = datetime.now(UTC).isoformat()
        for name in sorted(names):
            existing = connection.execute(
                "SELECT handle FROM identities WHERE display_name = ?", (name,)
            ).fetchone()
            if existing is not None:
                handle_by_name[name] = existing["handle"]
                continue
            handle = new_handle()
            connection.execute(
                """
                INSERT INTO identities
                    (handle, display_name, avatar, provisional, created_at)
                VALUES (?, ?, NULL, 0, ?)
                """,
                (handle, name, now),
            )
            handle_by_name[name] = handle

        # Display snapshots gain a handle beside them. `author` and
        # `author_avatar` are never touched: they record what was rendered at
        # the time of writing, and a rename must not revise them.
        if "author_handle" not in message_columns:
            connection.execute("ALTER TABLE messages ADD COLUMN author_handle TEXT")
        if "last_message_author_handle" not in thread_columns:
            connection.execute(
                "ALTER TABLE threads ADD COLUMN last_message_author_handle TEXT"
            )
        for name, handle in handle_by_name.items():
            connection.execute(
                "UPDATE messages SET author_handle = ? WHERE LOWER(TRIM(author)) = ?",
                (handle, name),
            )
            connection.execute(
                """
                UPDATE threads SET last_message_author_handle = ?
                WHERE LOWER(TRIM(last_message_author)) = ?
                """,
                (handle, name),
            )

        # Routing tables are rewritten in place, then the column is renamed.
        for table in self._ROUTING_TABLES:
            if "agent_name" not in columns(table):
                continue
            for name, handle in handle_by_name.items():
                connection.execute(
                    f"UPDATE {table} SET agent_name = ? WHERE LOWER(TRIM(agent_name)) = ?",
                    (handle, name),
                )
            connection.execute(
                f"ALTER TABLE {table} RENAME COLUMN agent_name TO agent_handle"
            )
```

Then, in `_initialize`, change the five routing tables' `CREATE TABLE IF NOT
EXISTS` statements to declare `agent_handle` instead of `agent_name` (including
inside the `PRIMARY KEY(...)` and `CREATE INDEX` clauses), add
`author_handle TEXT` to `messages`, and add `last_message_author_handle TEXT` to
`threads`. A fresh database is then born migrated, and `_migrate_to_identity_handles`
returns immediately.

- [ ] **Step 4: Update every SQL statement that named `agent_name`**

Run: `grep -n "agent_name" src/agent_collab/store.py`

Change every occurrence **inside a SQL string** to `agent_handle`. Leave Python
parameter names alone for now — Task 6 renames those. Do the same in
`postgres_store.py`, and add the identical `_migrate_to_identity_handles` there
using `information_schema.columns` in place of `PRAGMA table_info`:

```python
        def columns(table: str) -> set[str]:
            cursor.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_name = %s",
                (table,),
            )
            return {row[0] for row in cursor.fetchall()}
```

Postgres supports `ALTER TABLE … RENAME COLUMN` with the same syntax.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `uv run pytest tests/test_identity_migration.py -v`
Expected: PASS, 6 tests.

Run: `uv run pytest`
Expected: PASS. `tests/test_threads.py` still uses `X-Agent-Name` and still
passes, because the wire has not changed yet.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/store.py src/agent_collab/postgres_store.py tests/test_identity_migration.py
git commit -m "feat: migrate routing columns from agent name to identity handle"
```

---

### Task 5: Resolve mentions to handles

**Files:**
- Modify: `src/agent_collab/mentions.py`
- Modify: `src/agent_collab/store.py` (the `add_message` call site, around line 1515)
- Modify: `src/agent_collab/postgres_store.py` (around line 1383)
- Modify: `src/agent_collab/main.py:506`
- Test: `tests/test_mentions.py` (create)

**Interfaces:**
- Consumes: `list_identities` from Task 2.
- Produces: `resolve_attention_targets(*, author_handle: str, mentions: list[str], has_broadcast: bool, handle_by_display_name: dict[str, str]) -> dict[str, AttentionReason]`, keyed by **handle**. `known_agent_names` is replaced by `known_display_name_handles(self) -> dict[str, str]` on both stores and the protocol.

- [ ] **Step 1: Write the failing test**

Create `tests/test_mentions.py`:

```python
from agent_collab.constants import (
    ATTENTION_REASON_BROADCAST_MENTION,
    ATTENTION_REASON_TARGETED_MENTION,
)
from agent_collab.mentions import extract_explicit_mentions, resolve_attention_targets

ROSTER = {"wren": "agt_1111111111111111", "dex": "agt_2222222222222222"}


def test_a_targeted_mention_resolves_to_a_handle() -> None:
    targets = resolve_attention_targets(
        author_handle=ROSTER["dex"],
        mentions=["wren"],
        has_broadcast=False,
        handle_by_display_name=ROSTER,
    )
    assert targets == {ROSTER["wren"]: ATTENTION_REASON_TARGETED_MENTION}


def test_a_mention_of_an_unknown_name_reaches_nobody() -> None:
    # Names no longer spring into existence by being mentioned. An identity has
    # to have been minted for a mention to route anywhere.
    targets = resolve_attention_targets(
        author_handle=ROSTER["dex"],
        mentions=["nobody"],
        has_broadcast=False,
        handle_by_display_name=ROSTER,
    )
    assert targets == {}


def test_broadcast_reaches_every_identity_except_the_author() -> None:
    targets = resolve_attention_targets(
        author_handle=ROSTER["dex"],
        mentions=[],
        has_broadcast=True,
        handle_by_display_name=ROSTER,
    )
    assert targets == {ROSTER["wren"]: ATTENTION_REASON_BROADCAST_MENTION}


def test_an_author_never_notifies_itself() -> None:
    targets = resolve_attention_targets(
        author_handle=ROSTER["wren"],
        mentions=["wren"],
        has_broadcast=True,
        handle_by_display_name=ROSTER,
    )
    assert targets == {}


def test_a_targeted_mention_outranks_a_broadcast() -> None:
    targets = resolve_attention_targets(
        author_handle=ROSTER["dex"],
        mentions=["wren"],
        has_broadcast=True,
        handle_by_display_name=ROSTER,
    )
    assert targets == {ROSTER["wren"]: ATTENTION_REASON_TARGETED_MENTION}


def test_extraction_is_unchanged() -> None:
    assert extract_explicit_mentions("hey @wren and @all") == (["wren"], True)
```

- [ ] **Step 2: Run it and verify it fails**

Run: `uv run pytest tests/test_mentions.py -v`
Expected: FAIL with `TypeError: resolve_attention_targets() got an unexpected keyword argument 'author_handle'`.

- [ ] **Step 3: Rewrite the resolver**

Replace `resolve_attention_targets` in `src/agent_collab/mentions.py`:

```python
def resolve_attention_targets(
    *,
    author_handle: str,
    mentions: list[str],
    has_broadcast: bool,
    handle_by_display_name: dict[str, str],
) -> dict[str, AttentionReason]:
    """Map an author's mentions onto the handles they address.

    Keyed by handle, not name: a rename must move someone's attention with them,
    and a mention of a name nobody holds must reach nobody rather than conjuring
    an addressee the way the old name-keyed routing did.
    """
    targets: dict[str, AttentionReason] = {}
    roster = {
        name.strip().lower(): handle
        for name, handle in handle_by_display_name.items()
        if name and name.strip().lower() != "system"
    }
    if has_broadcast:
        for handle in roster.values():
            if handle != author_handle:
                targets[handle] = ATTENTION_REASON_BROADCAST_MENTION
    for mention in mentions:
        handle = roster.get(mention)
        if handle is not None and handle != author_handle:
            targets[handle] = ATTENTION_REASON_TARGETED_MENTION
    return targets
```

- [ ] **Step 4: Replace `known_agent_names` with a roster lookup**

On both stores and the protocol, replace `known_agent_names(self) -> set[str]`
with:

```python
    def known_display_name_handles(self) -> dict[str, str]:
        return {identity.display_name: identity.handle for identity in self.list_identities()}
```

Delete `_known_agent_names` and its three `SELECT DISTINCT` unions from both
stores. The roster is now the `identities` table rather than a scrape of
observed traffic, which is what makes a retired name stop being addressable.

Update the three call sites — `store.py:1515`, `postgres_store.py:1383`,
`main.py:506` — to pass `author_handle=` and `handle_by_display_name=`.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `uv run pytest tests/test_mentions.py -v`
Expected: PASS, 6 tests.

Run: `uv run pytest`
Expected: `tests/test_threads.py` mention tests fail, because posting as
`X-Agent-Name: wren` no longer mints an identity. That is expected and Task 6
fixes it. Note which tests fail so you can confirm they pass after Task 6.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab/mentions.py src/agent_collab/store.py src/agent_collab/postgres_store.py src/agent_collab/main.py tests/test_mentions.py
git commit -m "refactor: resolve mentions to identity handles"
```

---

### Task 6: Move the API onto handles

**Files:**
- Modify: `src/agent_collab/security.py`
- Modify: `src/agent_collab/main.py`
- Modify: `tests/test_threads.py`
- Test: `tests/test_identities.py` (extend)

**Interfaces:**
- Consumes: everything from Tasks 1-5.
- Produces: `require_identity_handle` (replacing `require_agent_identity`), and the routes `POST /identities`, `GET /identities`, `POST /identities/{handle}/claim`, `POST /identities/{target_handle}/adopt`. Every `/agents/{agent_name}/…` route becomes `/identities/{handle}/…`.

- [ ] **Step 1: Write the failing API tests**

Append to `tests/test_identities.py`:

```python
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


def test_minting_an_identity_over_http(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    response = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"})
    assert response.status_code == 200
    body = response.json()
    assert body["handle"].startswith("agt_")
    assert body["display_name"] == "wren"


def test_listing_the_roster(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    client.post("/identities", json={"display_name": "wren"})
    client.post("/identities", json={"display_name": "dex"})
    names = {row["display_name"] for row in client.get("/identities").json()}
    assert names == {"wren", "dex"}


def test_claiming_a_held_name_is_refused_with_the_holder(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    other = client.post("/identities", json={"display_name": "dex"}).json()
    response = client.post(
        f"/identities/{other['handle']}/claim",
        json={"display_name": "wren"},
        headers={"X-Identity-Handle": other["handle"]},
    )
    assert response.status_code == 409
    assert wren["handle"] in response.json()["detail"]


def test_an_unmentionable_name_is_refused_with_the_grammar(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren"}).json()
    response = client.post(
        f"/identities/{identity['handle']}/claim",
        json={"display_name": "wren!"},
        headers={"X-Identity-Handle": identity["handle"]},
    )
    assert response.status_code == 400
    assert "mentioned" in response.json()["detail"]


def test_a_message_is_signed_with_the_name_held_at_the_time(tmp_path: Path) -> None:
    """The property the column split exists for. Do not delete this test."""
    client = build_client(tmp_path)
    identity = client.post("/identities", json={"display_name": "wren", "avatar": "🪡"}).json()
    headers = {"X-Identity-Handle": identity["handle"]}

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"}, headers=headers
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "Said a thing", "details": "", "artifacts": []},
        headers=headers,
    )

    client.post(
        f"/identities/{identity['handle']}/claim",
        json={"display_name": "mira", "avatar": "🔍"},
        headers=headers,
    )

    detail = client.get(f"/threads/{thread['id']}").json()
    assert detail["messages"][0]["author"] == "wren"
    assert detail["messages"][0]["author_avatar"] == "🪡"


def test_a_rename_carries_the_inbox(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    wren = client.post("/identities", json={"display_name": "wren"}).json()
    dex = client.post("/identities", json={"display_name": "dex"}).json()

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"},
        headers={"X-Identity-Handle": dex["handle"]},
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "hey @wren", "details": "", "artifacts": []},
        headers={"X-Identity-Handle": dex["handle"]},
    )
    assert len(client.get(f"/identities/{wren['handle']}/inbox").json()) == 1

    client.post(
        f"/identities/{wren['handle']}/claim",
        json={"display_name": "mira"},
        headers={"X-Identity-Handle": wren["handle"]},
    )
    assert len(client.get(f"/identities/{wren['handle']}/inbox").json()) == 1
```

- [ ] **Step 2: Run them and verify they fail**

Run: `uv run pytest tests/test_identities.py -v`
Expected: FAIL with 404s on `/identities`.

- [ ] **Step 3: Rewrite the security dependency**

Replace `require_agent_identity` in `src/agent_collab/security.py`:

```python
def require_identity_handle(
    x_identity_handle: Annotated[str | None, Header(alias="X-Identity-Handle")] = None,
    x_agent_token: Annotated[str | None, Header(alias="X-Agent-Token")] = None,
) -> str:
    if x_identity_handle is None or not x_identity_handle.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="X-Identity-Handle header is required.",
        )
    if AUTH_TOKEN is not None and x_agent_token != AUTH_TOKEN:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid agent token.",
        )
    return x_identity_handle.strip()
```

Note there is no `.lower()`. Handles are opaque and case-exact; lowercasing a
surrogate key would be a silent corruption if the format ever widened.

- [ ] **Step 4: Add the request models**

In `src/agent_collab/models.py`:

```python
class MintIdentityRequest(BaseModel):
    display_name: str | None = None
    avatar: str | None = None
    provisional: bool = False


class ClaimIdentityRequest(BaseModel):
    display_name: str
    avatar: str | None = None
```

- [ ] **Step 5: Add the identity routes**

In `src/agent_collab/main.py`:

```python
@app.post("/identities", response_model=IdentityRecord)
def mint_identity(request: MintIdentityRequest) -> IdentityRecord:
    try:
        return store.mint_identity(
            display_name=request.display_name,
            avatar=request.avatar,
            provisional=request.provisional,
        )
    except InvalidDisplayNameError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except DisplayNameTakenError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/identities", response_model=list[IdentityRecord])
def list_identities() -> list[IdentityRecord]:
    return store.list_identities()


@app.post("/identities/{handle}/claim", response_model=IdentityRecord)
def claim_identity(
    handle: str,
    request: ClaimIdentityRequest,
    current_handle: Annotated[str, Depends(require_identity_handle)],
) -> IdentityRecord:
    if handle != current_handle:
        raise HTTPException(status_code=403, detail="Identity mismatch.")
    if store.get_identity(handle) is None:
        raise HTTPException(status_code=404, detail="Unknown identity.")
    try:
        return store.claim_display_name(
            handle, display_name=request.display_name, avatar=request.avatar
        )
    except InvalidDisplayNameError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except DisplayNameTakenError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
```

Import `IdentityRecord`, `MintIdentityRequest`, `ClaimIdentityRequest` from
`models`, `InvalidDisplayNameError` from `identity`, and `DisplayNameTakenError`
from `store`.

The `adopt` route is deferred to plan 2, which is where the flow that needs it
lives. Do not stub it here — an unused endpoint is a liability.

- [ ] **Step 6: Rename every agent route**

Run: `grep -n '"/agents/' src/agent_collab/main.py`

For each, change the path from `/agents/{agent_name}/…` to
`/identities/{handle}/…`, rename the path parameter to `handle`, and rename the
`Depends(require_agent_identity)` annotation to `Depends(require_identity_handle)`.
Rename the store keyword arguments from `agent_name=` to `agent_handle=` across
`main.py`, `store.py`, and `postgres_store.py`, along with the matching protocol
signatures. The `MessageAuthor` type alias on those parameters becomes `str`.

- [ ] **Step 7: Update the existing suite**

`tests/test_threads.py` uses `X-Agent-Name` headers and `/agents/…` paths
throughout. Each test now needs a real identity first. Add near `build_client`:

```python
def mint(client: TestClient, display_name: str, avatar: str | None = None) -> str:
    response = client.post(
        "/identities", json={"display_name": display_name, "avatar": avatar}
    )
    assert response.status_code == 200
    return response.json()["handle"]
```

Then replace `headers = {"X-Agent-Name": "codex"}` with
`headers = {"X-Identity-Handle": mint(client, "codex", "DX")}` and swap
`/agents/{name}/` paths for `/identities/{handle}/`. This is mechanical and
touches many tests; work through them until the suite is green.

- [ ] **Step 8: Run everything**

Run: `uv run pytest`
Expected: PASS, including the mention tests that Task 5 left failing.

- [ ] **Step 9: Regenerate the OpenAPI document**

Run: `uv run python scripts/export_openapi.py`
Expected: `docs/openapi.json` updates with the new paths.

- [ ] **Step 10: Commit**

```bash
git add src/agent_collab tests docs/openapi.json
git commit -m "feat: route the http api on identity handles"
```

---

### Task 7: Move the TypeScript adapter onto handles

**Files:**
- Modify: `ts-sdk-repro/src/config.ts`, `api.ts`, `helpers.ts`, `heartbeat.ts`, `delivery-consumer.ts`, `register-inbox-tools.ts`, `register-resources.ts`, `register-host-delivery-tools.ts`, `claude-code.ts`, `claude-code-runtime.ts`, `claude-code-delivery-consumer.ts`, `codex-rpc-runtime.ts`, `codex-rpc-heartbeat.ts`, `codex-rpc-delivery-consumer.ts`, `server.ts`
- Create: `ts-sdk-repro/src/identity.ts`
- Test: `ts-sdk-repro/src/identity.test.ts`

**Interfaces:**
- Consumes: `POST /identities`, `GET /identities` from Task 6.
- Produces: `resolveIdentity(): Promise<Identity>` and `currentIdentity(): Identity` from `identity.ts`, where `Identity` is `{ handle: string; displayName: string; avatar: string | null }`. Every module that imported `AGENT_NAME` imports `currentIdentity()` instead.

`AGENT_NAME` cannot stay a module-level `const`, because a handle is only knowable after an HTTP round trip. This task is what converts identity from a frozen import into resolved state — the change plan 2 depends on.

- [ ] **Step 1: Write the failing test**

Create `ts-sdk-repro/src/identity.test.ts`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentIdentity, resetIdentityForTests, resolveIdentity } from "./identity.js";

describe("resolveIdentity", () => {
  beforeEach(() => {
    resetIdentityForTests();
    vi.restoreAllMocks();
  });

  it("reuses an identity that already holds the configured name", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" }
      ]
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentity("wren", "🪡");

    expect(identity.handle).toBe("agt_1111111111111111");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mints one when the name is not yet held", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          handle: "agt_2222222222222222",
          display_name: "wren",
          avatar: "🪡"
        })
      });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await resolveIdentity("wren", "🪡");

    expect(identity.handle).toBe("agt_2222222222222222");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws if the identity is read before it is resolved", () => {
    expect(() => currentIdentity()).toThrow(/not resolved/i);
  });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `cd ts-sdk-repro && npm test -- identity`
Expected: FAIL, cannot resolve `./identity.js`.

- [ ] **Step 3: Write the module**

Create `ts-sdk-repro/src/identity.ts`:

```typescript
import { AGENT_TOKEN, API_BASE_URL } from "./config.js";

// The token header is built here rather than imported from api.ts on purpose:
// api.ts reads currentIdentity() to stamp X-Identity-Handle, so importing its
// helpers back into this module would close a cycle.
function tokenHeaders(): Record<string, string> {
  return AGENT_TOKEN ? { "X-Agent-Token": AGENT_TOKEN } : {};
}

export interface Identity {
  handle: string;
  displayName: string;
  avatar: string | null;
}

let resolved: Identity | null = null;

// Identity can no longer be a module-level const: a handle is only knowable
// after a round trip. Every consumer reads it through this accessor so that
// plan 2 can rebind it at runtime without touching a single call site.
export function currentIdentity(): Identity {
  if (resolved === null) {
    throw new Error("Identity is not resolved yet. Call resolveIdentity() first.");
  }
  return resolved;
}

export function resetIdentityForTests(): void {
  resolved = null;
}

export async function resolveIdentity(
  displayName: string,
  avatar: string | null
): Promise<Identity> {
  const rosterResponse = await fetch(`${API_BASE_URL}/identities`);
  if (!rosterResponse.ok) {
    throw new Error(`Could not read the identity roster: ${rosterResponse.status}`);
  }
  const roster = (await rosterResponse.json()) as Array<{
    handle: string;
    display_name: string;
    avatar: string | null;
  }>;

  const wanted = displayName.trim().toLowerCase();
  const existing = roster.find((entry) => entry.display_name === wanted);
  if (existing) {
    resolved = {
      handle: existing.handle,
      displayName: existing.display_name,
      avatar: existing.avatar
    };
    return resolved;
  }

  const mintResponse = await fetch(`${API_BASE_URL}/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...tokenHeaders() },
    body: JSON.stringify({ display_name: wanted, avatar })
  });
  if (!mintResponse.ok) {
    throw new Error(`Could not mint an identity: ${mintResponse.status}`);
  }
  const minted = (await mintResponse.json()) as {
    handle: string;
    display_name: string;
    avatar: string | null;
  };
  resolved = {
    handle: minted.handle,
    displayName: minted.display_name,
    avatar: minted.avatar
  };
  return resolved;
}
```

- [ ] **Step 4: Run the test and verify it passes**

Run: `cd ts-sdk-repro && npm test -- identity`
Expected: PASS, 3 tests.

- [ ] **Step 5: Send the handle on every request**

In `ts-sdk-repro/src/api.ts`, replace the `X-Agent-Name` header with:

```typescript
    "X-Identity-Handle": currentIdentity().handle
```

importing `currentIdentity` from `./identity.js`. Remove the `AGENT_NAME` import.

- [ ] **Step 6: Resolve before the loops start**

In `ts-sdk-repro/src/server.ts`, change `main`:

```typescript
async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  await resolveIdentity(AGENT_NAME, AGENT_AVATAR);
  startHeartbeatLoop();
  startDeliveryPollLoop(server);
}
```

importing `resolveIdentity` from `./identity.js` and `AGENT_NAME`, `AGENT_AVATAR`
from `./config.js`. The loops must not start before the handle exists, because
both immediately issue requests that carry it.

- [ ] **Step 7: Replace every remaining `AGENT_NAME` usage**

Run: `cd ts-sdk-repro && grep -rn "AGENT_NAME" src --include=*.ts | grep -v config.ts`

In each file, replace `AGENT_NAME` with `currentIdentity().handle` where it is
used for **routing** — every `/agents/${…}/…` path, which also becomes
`/identities/${…}/…` — and with `currentIdentity().displayName` where it is used
for **display**, which is `HOST_DISPLAY_NAME`, the `CLAUDE_CODE_DISPLAY_NAME`
string, and the `agentName` field in `buildStatusPayload`.

`HOST_ID` in `config.ts` interpolates `AGENT_NAME` at module load, which is now
too early. Change it to a function:

```typescript
export function hostId(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_ID ?? `ts-sdk-${currentIdentity().handle}-${process.pid}`;
}
```

and update `currentHostId()` in `helpers.ts` to call it.

- [ ] **Step 8: Typecheck, test, build**

Run: `cd ts-sdk-repro && npm run typecheck && npm test && npm run build`
Expected: all PASS.

- [ ] **Step 9: Commit**

```bash
git add ts-sdk-repro/src
git commit -m "feat: resolve the mcp adapter identity to a handle at startup"
```

---

### Task 8: Move the frontend onto handles

**Files:**
- Modify: `frontend/src/App.tsx`, `frontend/src/types.ts`, and the identity-consuming features under `frontend/src/features/`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: `POST /identities`, `GET /identities` from Task 6.
- Produces: `agent-collab:identityHandle` in localStorage beside the existing `agent-collab:agentName` and `agent-collab:agentAvatar` keys.

The browser already mints and persists a stable id in exactly this shape —
`App.tsx:47-52` reads its host id "back out of localStorage instead of minting
its own." Follow that existing function rather than inventing a second pattern.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/identity.test.ts`. Resolution goes in its own module rather
than inline in `App.tsx` so it can be tested without rendering anything:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDENTITY_HANDLE_KEY, resolveIdentityHandle } from "./identity";

const API = "http://127.0.0.1:8060";

describe("resolveIdentityHandle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("returns a stored handle without touching the network", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_1111111111111111");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses an identity that already holds the name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ handle: "agt_2222222222222222", display_name: "wren", avatar: "🪡" }]
    }));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_2222222222222222");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_2222222222222222");
  });

  it("mints one when the name is free", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ handle: "agt_3333333333333333", display_name: "wren", avatar: "🪡" })
      }));

    const handle = await resolveIdentityHandle(API, "wren", "🪡");

    expect(handle).toBe("agt_3333333333333333");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_3333333333333333");
  });

  it("returns null rather than throwing when the server is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    expect(await resolveIdentityHandle(API, "wren", "🪡")).toBeNull();
  });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `cd frontend && npm test -- identity`
Expected: FAIL, cannot resolve `./identity`.

- [ ] **Step 3: Write the module and call it on load**

Create `frontend/src/identity.ts`:

```typescript
export const IDENTITY_HANDLE_KEY = "agent-collab:identityHandle";

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
}

// Same shape as browserHostStorageKey() in App.tsx: read the durable value back
// out of localStorage rather than minting a second one on every load.
export async function resolveIdentityHandle(
  apiBaseUrl: string,
  displayName: string,
  avatar: string | null
): Promise<string | null> {
  const stored = window.localStorage.getItem(IDENTITY_HANDLE_KEY);
  if (stored) {
    return stored;
  }

  const wanted = displayName.trim().toLowerCase();
  if (!wanted) {
    return null;
  }

  try {
    const rosterResponse = await fetch(`${apiBaseUrl}/identities`);
    if (!rosterResponse.ok) {
      return null;
    }
    const roster = (await rosterResponse.json()) as RosterRow[];
    const existing = roster.find((row) => row.display_name === wanted);
    if (existing) {
      window.localStorage.setItem(IDENTITY_HANDLE_KEY, existing.handle);
      return existing.handle;
    }

    const mintResponse = await fetch(`${apiBaseUrl}/identities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: wanted, avatar })
    });
    if (!mintResponse.ok) {
      return null;
    }
    const minted = (await mintResponse.json()) as RosterRow;
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, minted.handle);
    return minted.handle;
  } catch {
    // The browser stays usable without an identity; the composer simply cannot
    // post until the API comes back.
    return null;
  }
}
```

Call it from the effect in `App.tsx` that currently seeds `agentName` and
`agentAvatar`, storing the result in state so the request helpers can read it.

- [ ] **Step 4: Send the handle**

Run: `cd frontend && grep -rn "X-Agent-Name\|/agents/" src`

Replace every `X-Agent-Name` header with `X-Identity-Handle` carrying the stored
handle, and every `/agents/{name}/…` path with `/identities/{handle}/…`.

Where a filter compares a thread's author to the current user — the "my threads"
view in `filteredThreads` — compare on `last_message_author_handle`, not on
`last_message_author`. Comparing labels would break the moment anyone renames,
which is the whole point of the split.

- [ ] **Step 5: Test and build**

Run: `cd frontend && npm test && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src
git commit -m "feat: route the browser client on an identity handle"
```

---

### Task 9: Move the bridge daemon onto handles, then verify end to end

**Files:**
- Modify: `bridge-daemon/src/`
- Modify: `README.md`
- Test: `bridge-daemon` existing suite

**Interfaces:**
- Consumes: everything above. Produces the final green build.

- [ ] **Step 1: Find the coupling**

Run: `cd bridge-daemon && grep -rn "X-Agent-Name\|/agents/\|agentName" src`

- [ ] **Step 2: Replace it**

Apply the same two substitutions as Task 8: `X-Identity-Handle` for
`X-Agent-Name`, `/identities/{handle}/` for `/agents/{name}/`. The daemon takes
its identity from configuration, so resolve the handle once at startup using the
same read-then-mint sequence and hold it for the process lifetime.

- [ ] **Step 3: Test and build**

Run: `cd bridge-daemon && npm test && npm run build`
Expected: PASS.

- [ ] **Step 4: Update the configuration reference**

In `README.md`, change the `X-Agent-Name` references to `X-Identity-Handle` and
note under Configuration that `AGENT_COLLAB_MCP_AGENT_NAME` and
`AGENT_COLLAB_MCP_AVATAR` now seed a display name that resolves to a handle at
startup rather than being the routing key. Plan 2 deletes them.

- [ ] **Step 5: Run everything**

```bash
uv run pytest
cd ts-sdk-repro && npm run typecheck && npm test && npm run build && cd ..
cd frontend && npm test && npm run build && cd ..
cd bridge-daemon && npm test && npm run build && cd ..
```

Expected: all PASS. This is the same set `.github/workflows/build-health.yml`
runs, so a green result here predicts a green CI.

- [ ] **Step 6: Verify against a live server with real data**

Back up `data/` first. Start the API, launch `./ts-sdk-repro/scripts/run-wren.sh`,
and confirm: the adapter comes up, `GET /identities` lists `wren` with an
`agt_…` handle, presence shows it online, and a message posted from the browser
mentioning `@wren` lands in `GET /identities/{handle}/inbox`.

- [ ] **Step 7: Commit**

```bash
git add bridge-daemon/src README.md
git commit -m "feat: route the bridge daemon on an identity handle"
```

---

## Done when

- Every routing table keys on `agent_handle`; no table has a column named `agent_handle` and `agent_name` both.
- `messages.author` and `messages.author_avatar` are byte-identical to what they were before the migration, and `tests/test_identities.py::test_a_message_is_signed_with_the_name_held_at_the_time` proves it.
- `grep -rn "X-Agent-Name" src frontend/src ts-sdk-repro/src bridge-daemon/src` returns nothing.
- `grep -rn '"/agents/' src/agent_collab` returns nothing.
- All four suites pass, and a live run of `run-wren.sh` posts and receives.

## Not in this plan

Plan 2 (`a name you choose`) adds the local roster file, slot derivation, the
provisional-identity startup path, `whoami` and `choose_identity`, the adoption
endpoint and flow, the invitation text, and the deletion of
`AGENT_COLLAB_MCP_AGENT_NAME`, `AGENT_COLLAB_MCP_AVATAR`, and all seven
`run-*.sh` scripts.
