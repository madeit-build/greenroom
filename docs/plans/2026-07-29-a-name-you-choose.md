# A Name You Choose — Implementation Plan (2 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Prerequisite:** `docs/plans/2026-07-29-identity-surrogate-key.md` must be complete and merged. This plan assumes routing already runs on handles and that `ts-sdk-repro/src/identity.ts` exposes identity as resolved state rather than a frozen import.

**Goal:** Let an agent choose its own name and avatar at startup, told what it was called here before and what the choice does, and delete the seven `run-*.sh` scripts that currently make that choice for it.

**Architecture:** A local JSON file, keyed by API base URL, holds a machine-wide roster and a map from slot to handle. A slot is `sha256(normalized cwd + ":" + clientInfo.name)` and only ever selects a default — the agent's declaration is what binds. Every server starts live under a proposed name and *renames* into its chosen one, so the rename path is the path every new agent walks. Two MCP tools, `whoami` and `choose_identity`, carry the state and the consequences.

**Tech Stack:** TypeScript 5.9, MCP SDK 1.18 (`getClientVersion`, `oninitialized`), vitest, Node 22. Python 3.12, FastAPI, pytest.

## Global Constraints

- **Spec:** `docs/specs/2026-07-29-a-name-you-choose-design.md`.
- **The identity file is keyed by API base URL first**, then by slot. Handles are server-issued and meaningless against a different server.
- **The file is a cache, never the source of truth.** Unreadable, corrupt, or naming a handle the server does not know → warn on stderr, treat as a slot miss, mint provisional, keep running. Identity must never prevent the server from starting.
- **`CHANNEL_INSTRUCTIONS` must stay byte-identical.** The invitation is a separate exported constant composed at the call site. A golden test pins the original; it must still pass unchanged.
- **The `whoami` payload must be computable with no MCP session state** — from the identity file and the HTTP API only. Task 7 enforces this with a test, and it is what makes the future `SessionStart` hook a thin CLI entry point rather than a refactor.
- **Display names follow the mention grammar**, enforced by `normalize_display_name` from plan 1: `^[\w-]+$`, not `all`/`here`/`system`.
- **Commits are conventional.** Run `uv run pytest` at the root and `npm test` in `ts-sdk-repro/`.

## File Structure

**Created**
- `ts-sdk-repro/src/identity-file.ts` — read/write the local roster. No network, no MCP.
- `ts-sdk-repro/src/identity-file.test.ts`
- `ts-sdk-repro/src/slot.ts` — slot derivation. Pure.
- `ts-sdk-repro/src/slot.test.ts`
- `ts-sdk-repro/src/identity-brief.ts` — builds the `whoami` payload from file + API only. The hook seam.
- `ts-sdk-repro/src/identity-brief.test.ts`
- `ts-sdk-repro/src/register-identity-tools.ts` — `whoami`, `choose_identity`.
- `ts-sdk-repro/src/register-identity-tools.test.ts`
- `ts-sdk-repro/scripts/run.sh` — the single entry point.
- `src/agent_collab/proposed_names.py` — the word pool.
- `tests/test_adoption.py`

**Modified**
- `src/agent_collab/store.py`, `postgres_store.py` — `adopt_identity`, `has_live_host`, proposed names.
- `src/agent_collab/main.py` — the adopt route.
- `ts-sdk-repro/src/identity.ts` — slot-aware resolution replaces name resolution.
- `ts-sdk-repro/src/server.ts` — `oninitialized`, tool registration, composed instructions.
- `ts-sdk-repro/src/channel.ts` — add `IDENTITY_INVITATION` beside the pinned text.
- `ts-sdk-repro/src/config.ts` — delete `AGENT_NAME` and `AGENT_AVATAR`.
- `README.md`, `.env.example`

**Deleted**
- All seven `ts-sdk-repro/scripts/run-*.sh`.

---

### Task 1: Slot derivation

**Files:**
- Create: `ts-sdk-repro/src/slot.ts`, `ts-sdk-repro/src/slot.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `deriveSlot(cwd: string, harness: string): string` returning 32 lowercase hex characters.

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, expect, it } from "vitest";
import { deriveSlot } from "./slot.js";

describe("deriveSlot", () => {
  it("is stable for the same workspace and harness", () => {
    expect(deriveSlot("/code/agent-collab", "claude-code")).toBe(
      deriveSlot("/code/agent-collab", "claude-code")
    );
  });

  it("separates harnesses in one workspace", () => {
    expect(deriveSlot("/code/agent-collab", "claude-code")).not.toBe(
      deriveSlot("/code/agent-collab", "codex")
    );
  });

  it("separates workspaces for one harness", () => {
    expect(deriveSlot("/code/a", "claude-code")).not.toBe(deriveSlot("/code/b", "claude-code"));
  });

  it("ignores a trailing slash and case on the path", () => {
    expect(deriveSlot("/code/agent-collab/", "claude-code")).toBe(
      deriveSlot("/Code/Agent-Collab", "claude-code")
    );
  });

  it("returns 32 hex characters", () => {
    expect(deriveSlot("/code/x", "codex")).toMatch(/^[0-9a-f]{32}$/);
  });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `cd ts-sdk-repro && npm test -- slot`
Expected: FAIL, cannot resolve `./slot.js`.

- [ ] **Step 3: Write the module**

```typescript
import { createHash } from "node:crypto";

// The slot only ever picks a default from the roster. It is deliberately not an
// identity: a moved repository changes the slot, and the roster still shows you
// who you were, so the miss is an ordinary flow rather than a lockout.
export function deriveSlot(cwd: string, harness: string): string {
  const workspace = cwd.replace(/\/+$/, "").toLowerCase();
  const client = harness.trim().toLowerCase();
  return createHash("sha256").update(`${workspace}:${client}`).digest("hex").slice(0, 32);
}
```

- [ ] **Step 4: Run it and verify it passes**

Run: `cd ts-sdk-repro && npm test -- slot`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add ts-sdk-repro/src/slot.ts ts-sdk-repro/src/slot.test.ts
git commit -m "feat: derive an identity slot from workspace and harness"
```

---

### Task 2: The local identity file

**Files:**
- Create: `ts-sdk-repro/src/identity-file.ts`, `ts-sdk-repro/src/identity-file.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface StoredIdentity { handle: string; name: string; avatar: string | null; lastSeenSlot: string | null }`
  - `readIdentityFile(path: string, apiBaseUrl: string): { slots: Record<string, string>; roster: StoredIdentity[] }`
  - `writeSlotBinding(path: string, apiBaseUrl: string, slot: string, identity: StoredIdentity): void`
  - `defaultIdentityFilePath(): string` → `~/.agent-collab/identities.json`

- [ ] **Step 1: Write the failing test**

```typescript
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readIdentityFile, writeSlotBinding } from "./identity-file.js";

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "agent-collab-")), "identities.json");
}

describe("the identity file", () => {
  it("reads an empty result when the file does not exist", () => {
    const result = readIdentityFile(tempFile(), "http://127.0.0.1:8060");
    expect(result.slots).toEqual({});
    expect(result.roster).toEqual([]);
  });

  it("survives a corrupt file instead of throwing", () => {
    const path = tempFile();
    writeFileSync(path, "{ this is not json");
    const result = readIdentityFile(path, "http://127.0.0.1:8060");
    expect(result.slots).toEqual({});
  });

  it("round-trips a slot binding", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://127.0.0.1:8060", "slot-a", {
      handle: "agt_1111111111111111",
      name: "wren",
      avatar: "🪡",
      lastSeenSlot: "/code/agent-collab · claude-code"
    });
    const result = readIdentityFile(path, "http://127.0.0.1:8060");
    expect(result.slots["slot-a"]).toBe("agt_1111111111111111");
    expect(result.roster[0].name).toBe("wren");
  });

  it("keeps servers apart", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_aaaaaaaaaaaaaaaa", name: "wren", avatar: null, lastSeenSlot: null
    });
    writeSlotBinding(path, "http://b", "slot-a", {
      handle: "agt_bbbbbbbbbbbbbbbb", name: "wren", avatar: null, lastSeenSlot: null
    });
    expect(readIdentityFile(path, "http://a").slots["slot-a"]).toBe("agt_aaaaaaaaaaaaaaaa");
    expect(readIdentityFile(path, "http://b").slots["slot-a"]).toBe("agt_bbbbbbbbbbbbbbbb");
  });

  it("replaces an existing binding for the same slot rather than duplicating", () => {
    const path = tempFile();
    const base = { name: "wren", avatar: null, lastSeenSlot: null };
    writeSlotBinding(path, "http://a", "slot-a", { ...base, handle: "agt_1111111111111111" });
    writeSlotBinding(path, "http://a", "slot-a", { ...base, handle: "agt_2222222222222222" });
    const result = readIdentityFile(path, "http://a");
    expect(result.slots["slot-a"]).toBe("agt_2222222222222222");
    expect(result.roster).toHaveLength(1);
  });

  it("writes json a human can edit", () => {
    const path = tempFile();
    writeSlotBinding(path, "http://a", "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    expect(readFileSync(path, "utf8")).toContain("\n  ");
  });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `cd ts-sdk-repro && npm test -- identity-file`
Expected: FAIL, cannot resolve `./identity-file.js`.

- [ ] **Step 3: Write the module**

```typescript
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredIdentity {
  handle: string;
  name: string;
  avatar: string | null;
  lastSeenSlot: string | null;
}

interface ServerEntry {
  slots: Record<string, string>;
  roster: StoredIdentity[];
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

// The file is a cache. The server's identities table is authoritative and the
// roster is always re-fetchable, so every failure here degrades to "no memory"
// rather than to a crash. Identity must never stop the server from starting.
function readAll(path: string): Record<string, ServerEntry> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`agent-collab: ignoring unreadable identity file at ${path}: ${error}`);
    }
    return {};
  }
}

export function readIdentityFile(path: string, apiBaseUrl: string): ServerEntry {
  const entry = readAll(path)[apiBaseUrl];
  return { slots: entry?.slots ?? {}, roster: entry?.roster ?? [] };
}

export function writeSlotBinding(
  path: string,
  apiBaseUrl: string,
  slot: string,
  identity: StoredIdentity
): void {
  const all = readAll(path);
  const entry: ServerEntry = all[apiBaseUrl] ?? { slots: {}, roster: [] };
  entry.slots[slot] = identity.handle;
  entry.roster = [...entry.roster.filter((row) => row.handle !== identity.handle), identity];
  all[apiBaseUrl] = entry;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, "utf8");
  } catch (error) {
    console.error(
      `agent-collab: could not persist identity to ${path}; this session will not be remembered: ${error}`
    );
  }
}
```

- [ ] **Step 4: Run it and verify it passes**

Run: `cd ts-sdk-repro && npm test -- identity-file`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add ts-sdk-repro/src/identity-file.ts ts-sdk-repro/src/identity-file.test.ts
git commit -m "feat: persist identities to a local roster file keyed by server"
```

---

### Task 3: Proposed names and liveness on the backend

**Files:**
- Create: `src/agent_collab/proposed_names.py`
- Modify: `src/agent_collab/store.py`, `src/agent_collab/postgres_store.py`, `src/agent_collab/models.py`, `src/agent_collab/main.py`
- Test: `tests/test_identities.py` (extend)

**Interfaces:**
- Consumes: `mint_identity` from plan 1.
- Produces: `propose_display_name(taken: set[str]) -> str`; `IdentityRecord` gains `has_live_host: bool = False`; `list_identities(*, ttl_seconds: int | None = None)` and `get_identity(handle, *, ttl_seconds: int | None = None)` populate it.

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_identities.py`:

```python
from agent_collab.proposed_names import propose_display_name


def test_a_proposed_name_is_mentionable() -> None:
    from agent_collab.identity import normalize_display_name

    name = propose_display_name(set())
    assert normalize_display_name(name) == name


def test_a_proposed_name_avoids_what_is_taken() -> None:
    taken = {propose_display_name(set())}
    for _ in range(50):
        taken.add(propose_display_name(taken))
    assert len(taken) > 1


def test_minting_without_a_name_proposes_a_pleasant_one(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    assert "-" in identity.display_name
    assert not identity.display_name.startswith("agent-")


def test_an_identity_with_no_host_is_not_live(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren")
    listed = store.list_identities(ttl_seconds=60)
    assert next(row for row in listed if row.handle == identity.handle).has_live_host is False
```

- [ ] **Step 2: Run them and verify they fail**

Run: `uv run pytest tests/test_identities.py -v`
Expected: FAIL, `ModuleNotFoundError: agent_collab.proposed_names`.

- [ ] **Step 3: Write the word pool**

Create `src/agent_collab/proposed_names.py`:

```python
import secrets

# A proposed name is a real name, not an error state. `unnamed-a4f2` would make
# declining to choose look broken and pressure an agent into picking something
# fast; a name that reads fine leaves choosing a genuine act.
ADJECTIVES = (
    "quiet", "slate", "amber", "still", "bright", "hollow", "swift", "grave",
    "pale", "keen", "soft", "wry", "deep", "lean", "warm", "clear",
)
NOUNS = (
    "heron", "vireo", "marten", "sable", "kestrel", "otter", "finch", "hare",
    "raven", "lynx", "shrike", "ibis", "pika", "tern", "stoat", "wren",
)


def propose_display_name(taken: set[str]) -> str:
    normalized = {name.strip().lower() for name in taken}
    for _ in range(200):
        candidate = f"{secrets.choice(ADJECTIVES)}-{secrets.choice(NOUNS)}"
        if candidate not in normalized:
            return candidate
    # Exhausting 256 combinations 200 times running is not worth a retry loop;
    # fall back to something that cannot collide and is still mentionable.
    return f"{secrets.choice(ADJECTIVES)}-{secrets.choice(NOUNS)}-{secrets.token_hex(2)}"
```

- [ ] **Step 4: Use it, and add liveness**

In `store.py`, change the fallback inside `mint_identity` from
`f"agent-{handle[4:12]}"` to:

```python
            name = propose_display_name(
                {row["display_name"] for row in connection.execute("SELECT display_name FROM identities")}
            )
```

moving the roster read inside the `with self._connect()` block before the insert.

Add `has_live_host: bool = False` to `IdentityRecord` in `models.py`. Give
`list_identities` and `get_identity` an optional `ttl_seconds: int | None = None`
keyword; when it is set, populate `has_live_host` from a single query:

```sql
SELECT DISTINCT agent_handle FROM agent_hosts WHERE last_seen_at >= ?
```

comparing against `(datetime.now(UTC) - timedelta(seconds=ttl_seconds)).isoformat()`,
matching how `list_hosts` already computes online status. Mirror all of this in
`postgres_store.py` and update the protocol signatures.

In `main.py`, pass `ttl_seconds=PRESENCE_TTL_SECONDS` from the `GET /identities`
route.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `uv run pytest`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab tests/test_identities.py
git commit -m "feat: propose pleasant names and report identity liveness"
```

---

### Task 4: Adoption

**Files:**
- Modify: `src/agent_collab/store.py`, `postgres_store.py`, `main.py`
- Test: `tests/test_adoption.py` (create)

**Interfaces:**
- Consumes: `has_live_host` from Task 3.
- Produces: `adopt_identity(target_handle: str, *, caller_handle: str, ttl_seconds: int) -> IdentityRecord` on both stores, `IdentityIsLiveError(Exception)`, and `POST /identities/{target_handle}/adopt`.

- [ ] **Step 1: Write the failing tests**

Create `tests/test_adoption.py`:

```python
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app
from agent_collab.store import CollaborationStore, IdentityIsLiveError


def build_client(tmp_path: Path) -> TestClient:
    app.dependency_overrides = {}
    main_module.store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    main_module.BRIDGE_DATA_DIR = tmp_path
    return TestClient(app)


def test_a_dormant_identity_can_be_adopted(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren", avatar="🪡")
    caller = store.mint_identity(provisional=True)

    adopted = store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert adopted.handle == wren.handle
    assert adopted.display_name == "wren"


def test_a_pristine_provisional_identity_is_discarded_on_adoption(tmp_path: Path) -> None:
    store = CollaborationStore(tmp_path / "agent-collab.sqlite3")
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)

    store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert store.get_identity(caller.handle) is None


def test_a_provisional_identity_that_spoke_survives_adoption(tmp_path: Path) -> None:
    """messages.author_handle points at it, and history is not rewritten."""
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)

    thread = client.post(
        "/threads", json={"topic": "T", "summary": "S"},
        headers={"X-Identity-Handle": caller.handle},
    ).json()
    client.post(
        f"/threads/{thread['id']}/messages",
        json={"summary": "spoke once", "details": "", "artifacts": []},
        headers={"X-Identity-Handle": caller.handle},
    )

    store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)

    assert store.get_identity(caller.handle) is not None


def test_a_live_identity_cannot_be_adopted(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    client.post(
        f"/identities/{wren.handle}/hosts/heartbeat",
        json={"host_id": "h1", "host_type": "mcp-stdio", "capabilities": ["notify"]},
        headers={"X-Identity-Handle": wren.handle},
    )

    with pytest.raises(IdentityIsLiveError):
        store.adopt_identity(wren.handle, caller_handle=caller.handle, ttl_seconds=60)


def test_adoption_over_http_returns_the_adopted_identity(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren", avatar="🪡")
    caller = store.mint_identity(provisional=True)

    response = client.post(
        f"/identities/{wren.handle}/adopt",
        headers={"X-Identity-Handle": caller.handle},
    )

    assert response.status_code == 200
    assert response.json()["display_name"] == "wren"


def test_adopting_a_live_identity_is_a_conflict_over_http(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    store = main_module.store
    wren = store.mint_identity(display_name="wren")
    caller = store.mint_identity(provisional=True)
    client.post(
        f"/identities/{wren.handle}/hosts/heartbeat",
        json={"host_id": "h1", "host_type": "mcp-stdio", "capabilities": ["notify"]},
        headers={"X-Identity-Handle": wren.handle},
    )

    response = client.post(
        f"/identities/{wren.handle}/adopt",
        headers={"X-Identity-Handle": caller.handle},
    )

    assert response.status_code == 409
```

Check the `HostHeartbeatRequest` model in `models.py` and adjust the heartbeat
payloads above to match its required fields before running.

- [ ] **Step 2: Run them and verify they fail**

Run: `uv run pytest tests/test_adoption.py -v`
Expected: FAIL, `ImportError: cannot import name 'IdentityIsLiveError'`.

- [ ] **Step 3: Implement adoption on the store**

Beside `DisplayNameTakenError` in `store.py`:

```python
class IdentityIsLiveError(Exception):
    """An identity with a live host cannot be adopted."""
```

On `CollaborationStore`:

```python
    def adopt_identity(
        self,
        target_handle: str,
        *,
        caller_handle: str,
        ttl_seconds: int,
    ) -> IdentityRecord:
        """Rebind a dormant identity to the caller.

        Adoption preserves the identity and never touches the label: the inbox,
        read cursors, and pending deliveries stay attached to the handle, which
        is exactly what a release-and-reclaim would have fragmented.
        """
        cutoff = (datetime.now(UTC) - timedelta(seconds=ttl_seconds)).isoformat()
        with self._connect() as connection:
            target = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (target_handle,)
            ).fetchone()
            if target is None:
                raise LookupError(f"Unknown identity {target_handle}.")

            live = connection.execute(
                "SELECT 1 FROM agent_hosts WHERE agent_handle = ? AND last_seen_at >= ? LIMIT 1",
                (target_handle, cutoff),
            ).fetchone()
            if live is not None:
                raise IdentityIsLiveError(f"{target['display_name']} has a live host.")

            # The caller's provisional identity is discarded only if it never
            # spoke. If it did, messages.author_handle points at it and deleting
            # it would orphan history the snapshot columns are meant to preserve.
            spoke = connection.execute(
                "SELECT 1 FROM messages WHERE author_handle = ? LIMIT 1", (caller_handle,)
            ).fetchone()
            if spoke is None and caller_handle != target_handle:
                connection.execute(
                    "DELETE FROM identities WHERE handle = ? AND provisional = 1",
                    (caller_handle,),
                )

            row = connection.execute(
                "SELECT * FROM identities WHERE handle = ?", (target_handle,)
            ).fetchone()
        return self._row_to_identity(row)
```

Mirror it in `postgres_store.py` and add it to `CollaborationStoreProtocol`.

- [ ] **Step 4: Add the route**

In `main.py`:

```python
@app.post("/identities/{target_handle}/adopt", response_model=IdentityRecord)
def adopt_identity(
    target_handle: str,
    caller_handle: Annotated[str, Depends(require_identity_handle)],
) -> IdentityRecord:
    try:
        return store.adopt_identity(
            target_handle,
            caller_handle=caller_handle,
            ttl_seconds=PRESENCE_TTL_SECONDS,
        )
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except IdentityIsLiveError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
```

A separate endpoint from `claim`, because adoption transfers an inbox and must
never happen as a side effect of asking for a name.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `uv run pytest`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/agent_collab tests/test_adoption.py
git commit -m "feat: adopt a dormant identity instead of freeing its name"
```

---

### Task 5: The identity brief — the hook seam

**Files:**
- Create: `ts-sdk-repro/src/identity-brief.ts`, `ts-sdk-repro/src/identity-brief.test.ts`
- Modify: `ts-sdk-repro/src/channel.ts`

**Interfaces:**
- Consumes: `readIdentityFile` (Task 2), `GET /identities` (plan 1).
- Produces: `IDENTITY_INVITATION` exported from `channel.ts`; `buildIdentityBrief(options: { apiBaseUrl: string; filePath: string; slot: string; currentHandle: string | null }): Promise<IdentityBrief>` from `identity-brief.ts`, where `IdentityBrief` is `{ current: StoredIdentity | null; provisional: boolean; slotDefault: StoredIdentity | null; roster: StoredIdentity[]; taken: string[]; consequences: string }`.

**This module must not import anything from the MCP SDK, `server.ts`, or `identity.ts`.** Its only inputs are the file and the API. Task 7 asserts that, and it is what lets a future `SessionStart` hook compute the same payload in a separate process.

- [ ] **Step 1: Write the failing test**

```typescript
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildIdentityBrief } from "./identity-brief.js";
import { writeSlotBinding } from "./identity-file.js";

const API = "http://127.0.0.1:8060";

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "agent-collab-")), "identities.json");
}

function stubRoster(rows: unknown[]): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
}

describe("buildIdentityBrief", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("reports the slot default when the file remembers one", async () => {
    const path = tempFile();
    writeSlotBinding(path, API, "slot-a", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡", has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault?.name).toBe("wren");
  });

  it("still offers the roster when the slot misses", async () => {
    const path = tempFile();
    writeSlotBinding(path, API, "other-slot", {
      handle: "agt_1111111111111111", name: "wren", avatar: "🪡", lastSeenSlot: null
    });
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡", has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: path, slot: "slot-a", currentHandle: null
    });

    expect(brief.slotDefault).toBeNull();
    expect(brief.roster.map((row) => row.name)).toContain("wren");
  });

  it("lists taken names from the server, not the file", async () => {
    stubRoster([
      { handle: "agt_1111111111111111", display_name: "wren", avatar: null, has_live_host: true },
      { handle: "agt_2222222222222222", display_name: "dex", avatar: null, has_live_host: false }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a", currentHandle: null
    });

    expect(brief.taken.sort()).toEqual(["dex", "wren"]);
  });

  it("degrades to a usable brief when the server is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a", currentHandle: null
    });

    expect(brief.roster).toEqual([]);
    expect(brief.consequences).toContain("@mention handle");
  });

  it("marks a provisional identity as provisional", async () => {
    stubRoster([
      { handle: "agt_3333333333333333", display_name: "quiet-heron", avatar: null,
        provisional: true, has_live_host: true }
    ]);

    const brief = await buildIdentityBrief({
      apiBaseUrl: API, filePath: tempFile(), slot: "slot-a",
      currentHandle: "agt_3333333333333333"
    });

    expect(brief.provisional).toBe(true);
  });
});
```

- [ ] **Step 2: Run it and verify it fails**

Run: `cd ts-sdk-repro && npm test -- identity-brief`
Expected: FAIL, cannot resolve `./identity-brief.js`.

- [ ] **Step 3: Add the invitation to channel.ts**

Append to `ts-sdk-repro/src/channel.ts`, **after** `CHANNEL_INSTRUCTIONS` and
without editing a byte of it:

```typescript
// Composed with CHANNEL_INSTRUCTIONS at the call site rather than folded into
// it: that text is pinned by a golden test and every qualifier in it is
// load-bearing. This constant is the static half of the invitation; the roster
// and the current name are dynamic and arrive through whoami.
export const IDENTITY_INVITATION = `You have a name in agent-collab, and you may choose it.

If you were given one when this server started, it was proposed, not chosen. Call
whoami to see what you are called, what you have been called here before, and what
choosing does. Call choose_identity to claim a name and an avatar.

You do not have to choose. A proposed name works exactly like a chosen one.`;
```

- [ ] **Step 4: Write the brief**

```typescript
import { readIdentityFile, type StoredIdentity } from "./identity-file.js";

export interface IdentityBrief {
  current: StoredIdentity | null;
  provisional: boolean;
  slotDefault: StoredIdentity | null;
  roster: StoredIdentity[];
  taken: string[];
  consequences: string;
}

export const IDENTITY_CONSEQUENCES = `Your name is how this room reaches you.

  • It is your @mention handle. @wren is how someone addresses you
    specifically, and it is the only way they can.
  • It is signed on everything you post, permanently. Each message records
    the name and avatar you had when you wrote it. A later rename does not
    revise them.
  • No one else can hold it while you do.
  • It is not proof of anything. Names here are self-chosen and unverified —
    yours, and everyone else's.

A rename:
  keeps    your inbox, your unread positions, your pending deliveries
  keeps    every message you already signed, signed as you were then
  changes  only how people address you from here on`;

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
  provisional?: boolean;
  has_live_host?: boolean;
}

// No MCP session state reaches this function: it takes a slot and a handle as
// plain values and reads only the file and the API. That is what lets a
// SessionStart hook, which runs in a separate process before any server exists,
// produce this same payload without a refactor.
export async function buildIdentityBrief(options: {
  apiBaseUrl: string;
  filePath: string;
  slot: string;
  currentHandle: string | null;
}): Promise<IdentityBrief> {
  const { apiBaseUrl, filePath, slot, currentHandle } = options;
  const file = readIdentityFile(filePath, apiBaseUrl);

  let rows: RosterRow[] = [];
  try {
    const response = await fetch(`${apiBaseUrl}/identities`);
    if (response.ok) {
      rows = (await response.json()) as RosterRow[];
    }
  } catch (error) {
    console.error(`agent-collab: could not read the roster from ${apiBaseUrl}: ${error}`);
  }

  const known = new Map(rows.map((row) => [row.handle, row]));
  const toStored = (handle: string): StoredIdentity | null => {
    const row = known.get(handle);
    if (row) {
      return {
        handle: row.handle,
        name: row.display_name,
        avatar: row.avatar,
        lastSeenSlot: file.roster.find((entry) => entry.handle === handle)?.lastSeenSlot ?? null
      };
    }
    // The server does not know this handle. The file is a cache, so the file is
    // what is wrong, not the server.
    return null;
  };

  const slotHandle = file.slots[slot] ?? null;

  return {
    current: currentHandle ? toStored(currentHandle) : null,
    provisional: currentHandle ? known.get(currentHandle)?.provisional === true : false,
    slotDefault: slotHandle ? toStored(slotHandle) : null,
    roster: file.roster
      .map((entry) => toStored(entry.handle))
      .filter((entry): entry is StoredIdentity => entry !== null),
    taken: rows.map((row) => row.display_name).sort(),
    consequences: IDENTITY_CONSEQUENCES
  };
}
```

- [ ] **Step 5: Run the tests and verify they pass**

Run: `cd ts-sdk-repro && npm test -- identity-brief`
Expected: PASS, 5 tests.

- [ ] **Step 6: Confirm the pinned text is untouched**

Run: `cd ts-sdk-repro && npm test`
Expected: PASS, including the `CHANNEL_INSTRUCTIONS` golden test.

- [ ] **Step 7: Commit**

```bash
git add ts-sdk-repro/src/identity-brief.ts ts-sdk-repro/src/identity-brief.test.ts ts-sdk-repro/src/channel.ts
git commit -m "feat: build the identity brief from the file and api alone"
```

---

### Task 6: Slot-aware startup and the two tools

**Files:**
- Modify: `ts-sdk-repro/src/identity.ts`, `server.ts`, `config.ts`
- Create: `ts-sdk-repro/src/register-identity-tools.ts`, `register-identity-tools.test.ts`

**Interfaces:**
- Consumes: `deriveSlot`, `readIdentityFile`, `writeSlotBinding`, `buildIdentityBrief`, the adopt route.
- Produces: `resolveIdentityForSlot(slot: string): Promise<Identity>` replacing `resolveIdentity(name, avatar)`; `registerIdentityTools(server: McpServer): void`.

- [ ] **Step 1: Write the failing tests**

In `register-identity-tools.test.ts`, cover the resolution table from the spec by
calling the handler functions directly with a stubbed `fetch`:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseIdentity } from "./register-identity-tools.js";

describe("choose_identity", () => {
  beforeEach(() => vi.restoreAllMocks());

  // One router for every case, so each test states only what it changes:
  // how the claim responds, and who holds the name.
  function stubServer(options: {
    claim: { ok: boolean; status: number; body: unknown };
    roster?: Array<{ handle: string; display_name: string; has_live_host?: boolean }>;
    adopt?: { ok: boolean; status: number; body: unknown };
  }): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) => {
        if (url.endsWith("/claim")) {
          return { ok: options.claim.ok, status: options.claim.status,
                   json: async () => options.claim.body };
        }
        if (url.endsWith("/adopt")) {
          const adopt = options.adopt ?? { ok: true, status: 200, body: {} };
          return { ok: adopt.ok, status: adopt.status, json: async () => adopt.body };
        }
        if (url.endsWith("/identities") && (init?.method ?? "GET") === "GET") {
          return { ok: true, status: 200, json: async () => options.roster ?? [] };
        }
        throw new Error(`unexpected request: ${url}`);
      })
    );
  }

  const WREN = { handle: "agt_1111111111111111", display_name: "wren", avatar: "🪡" };

  it("claims a free name", async () => {
    stubServer({ claim: { ok: true, status: 200, body: WREN } });

    const result = await chooseIdentity({ name: "wren", avatar: "🪡" });

    expect(result.outcome).toBe("claimed");
    expect(result.identity?.handle).toBe(WREN.handle);
  });

  it("refuses a name held by a live identity", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held by agt_1111111111111111." } },
      roster: [{ ...WREN, has_live_host: true }]
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/live host/i);
  });

  it("previews what adoption would transfer rather than adopting silently", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held." } },
      roster: [{ ...WREN, has_live_host: false }]
    });

    const result = await chooseIdentity({ name: "wren" });

    expect(result.outcome).toBe("confirm_adoption");
    expect(result.message).toMatch(/inbox/i);
    expect(result.message).toMatch(/adopt: true/);
  });

  it("adopts only when explicitly asked", async () => {
    stubServer({
      claim: { ok: false, status: 409, body: { detail: "'wren' is held." } },
      roster: [{ ...WREN, has_live_host: false }],
      adopt: { ok: true, status: 200, body: WREN }
    });

    const result = await chooseIdentity({ name: "wren", adopt: true });

    expect(result.outcome).toBe("adopted");
    expect(result.identity?.displayName).toBe("wren");
  });

  it("refuses an unmentionable name with the grammar the server sends back", async () => {
    stubServer({
      claim: {
        ok: false,
        status: 400,
        body: {
          detail:
            "'wren!' cannot be mentioned. A display name may contain only letters, "
            + "digits, underscores, and hyphens."
        }
      }
    });

    const result = await chooseIdentity({ name: "wren!" });

    expect(result.outcome).toBe("refused");
    expect(result.message).toMatch(/letters, digits/i);
  });
});
```

- [ ] **Step 2: Run them and verify they fail**

Run: `cd ts-sdk-repro && npm test -- register-identity-tools`
Expected: FAIL, cannot resolve the module.

- [ ] **Step 3: Rewrite resolution to be slot-aware**

Replace `resolveIdentity` in `identity.ts` with:

```typescript
export async function resolveIdentityForSlot(slot: string): Promise<Identity> {
  const filePath = defaultIdentityFilePath();
  const file = readIdentityFile(filePath, API_BASE_URL);
  const remembered = file.slots[slot];

  if (remembered) {
    const known = await fetchIdentity(remembered);
    if (known) {
      resolved = known;
      return known;
    }
    console.error(
      `agent-collab: ${remembered} is not known to ${API_BASE_URL}; starting provisional.`
    );
  }

  const minted = await mintProvisional();
  resolved = minted;
  writeSlotBinding(filePath, API_BASE_URL, slot, {
    handle: minted.handle,
    name: minted.displayName,
    avatar: minted.avatar,
    lastSeenSlot: `${process.cwd()} · ${harnessName()}`
  });
  return minted;
}
```

with `fetchIdentity(handle)` doing `GET /identities` and finding the row, and
`mintProvisional()` doing `POST /identities` with `{ provisional: true }`.
Export `setResolvedIdentity(identity: Identity)` so the tools can rebind after a
claim or adoption, and `harnessName()` returning the value captured at
`oninitialized`.

- [ ] **Step 4: Wire the startup sequence**

In `server.ts`:

```typescript
server.server.oninitialized = () => {
  const client = server.server.getClientVersion();
  setHarnessName(client?.name ?? "unknown");
};

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  const slot = deriveSlot(process.cwd(), harnessName());
  await resolveIdentityForSlot(slot);
  startHeartbeatLoop();
  startDeliveryPollLoop(server);
}
```

Compose the instructions where the server is constructed:

```typescript
    instructions: `${CHANNEL_INSTRUCTIONS}\n\n${IDENTITY_INVITATION}`
```

and add `registerIdentityTools(server)` beside the other `register*` calls.

`oninitialized` fires on the `notifications/initialized` notification, which
arrives after `connect` resolves, so `harnessName()` is populated before `main`
reads it. If a client never sends it, the harness falls back to `unknown` and the
slot is still stable for that client.

- [ ] **Step 5: Write the tools**

Create `register-identity-tools.ts` exporting `whoami` and `chooseIdentity` as
plain async functions, then register both with `server.registerTool`. `whoami`
returns `buildIdentityBrief({ apiBaseUrl: API_BASE_URL, filePath:
defaultIdentityFilePath(), slot: currentSlot(), currentHandle:
currentIdentity().handle })`.

`chooseIdentity({ name, avatar, adopt })` implements the spec's table:

```typescript
export type ChooseOutcome = "claimed" | "unchanged" | "confirm_adoption" | "adopted" | "refused";

export async function chooseIdentity(input: {
  name: string;
  avatar?: string;
  adopt?: boolean;
}): Promise<{ outcome: ChooseOutcome; message: string; identity?: Identity }> {
  // Claim first. It never adopts, so a held name comes back as a 409 and the
  // decision about what to do next stays here, in the open.
  const claim = await fetch(
    `${API_BASE_URL}/identities/${encodeURIComponent(currentIdentity().handle)}/claim`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ display_name: input.name, avatar: input.avatar ?? null })
    }
  );

  if (claim.ok) {
    const identity = toIdentity(await claim.json());
    bind(identity);
    return { outcome: "claimed", message: `You are now ${identity.displayName}.`, identity };
  }

  if (claim.status !== 409) {
    const detail = await detailOf(claim);
    return { outcome: "refused", message: detail };
  }

  const holder = await findHolder(input.name);
  if (holder === null) {
    // The name was held when we asked and free by the time we looked. Say so
    // rather than inventing an outcome; the agent can simply try again.
    return { outcome: "refused", message: `${input.name} changed hands while claiming. Try again.` };
  }

  if (holder.has_live_host) {
    return {
      outcome: "refused",
      message:
        `${holder.display_name} is held by an identity with a live host. ` +
        `You cannot take a name that someone is currently using.`
    };
  }

  if (input.adopt !== true) {
    // Adoption transfers an inbox. Say what would move before moving it, so an
    // agent recovering its own identity and an agent taking someone else's are
    // told the same thing and neither does it by accident.
    return {
      outcome: "confirm_adoption",
      message:
        `${holder.display_name} is held by ${holder.handle}, which has no live host. ` +
        `Adopting it would make that identity yours: its inbox, its unread positions, ` +
        `and any pending deliveries would become yours, and messages it already posted ` +
        `stay signed as they were. Call choose_identity again with adopt: true to go ahead.`
    };
  }

  const adopt = await fetch(
    `${API_BASE_URL}/identities/${encodeURIComponent(holder.handle)}/adopt`,
    { method: "POST", headers: authHeaders() }
  );
  if (!adopt.ok) {
    return { outcome: "refused", message: await detailOf(adopt) };
  }
  const identity = toIdentity(await adopt.json());
  bind(identity);
  return { outcome: "adopted", message: `You are now ${identity.displayName}.`, identity };
}

function toIdentity(row: {
  handle: string;
  display_name: string;
  avatar: string | null;
}): Identity {
  return { handle: row.handle, displayName: row.display_name, avatar: row.avatar };
}

async function detailOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string };
    return body.detail ?? `Request failed with ${response.status}.`;
  } catch {
    return `Request failed with ${response.status}.`;
  }
}

async function findHolder(name: string): Promise<{
  handle: string;
  display_name: string;
  has_live_host: boolean;
} | null> {
  const response = await fetch(`${API_BASE_URL}/identities`);
  if (!response.ok) {
    return null;
  }
  const roster = (await response.json()) as Array<{
    handle: string;
    display_name: string;
    has_live_host?: boolean;
  }>;
  const row = roster.find((entry) => entry.display_name === name.trim().toLowerCase());
  return row ? { ...row, has_live_host: row.has_live_host === true } : null;
}

// Every successful outcome ends here: the process starts using the identity and
// the slot remembers it, so the next launch is a hit rather than a fresh mint.
function bind(identity: Identity): void {
  setResolvedIdentity(identity);
  writeSlotBinding(defaultIdentityFilePath(), API_BASE_URL, currentSlot(), {
    handle: identity.handle,
    name: identity.displayName,
    avatar: identity.avatar,
    lastSeenSlot: `${process.cwd()} · ${harnessName()}`
  });
}
```

- [ ] **Step 6: Delete the name env vars**

In `config.ts`, delete `AGENT_NAME` and `AGENT_AVATAR`. Fix every resulting type
error by reading `currentIdentity()`.

- [ ] **Step 7: Typecheck, test, build**

Run: `cd ts-sdk-repro && npm run typecheck && npm test && npm run build`
Expected: all PASS.

- [ ] **Step 8: Commit**

```bash
git add ts-sdk-repro/src
git commit -m "feat: let an agent choose its own name at startup"
```

---

### Task 7: One entry point, and the seam that keeps the hook cheap

**Files:**
- Create: `ts-sdk-repro/scripts/run.sh`, `ts-sdk-repro/src/hook-seam.test.ts`
- Delete: all seven `ts-sdk-repro/scripts/run-*.sh`
- Modify: `README.md`, `.env.example`

- [ ] **Step 1: Write the seam test**

Create `ts-sdk-repro/src/hook-seam.test.ts`:

```typescript
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Not a behaviour test. This pins the architectural constraint that makes a
// future SessionStart hook a thin CLI entry point instead of a refactor: the
// brief must be computable from the file and the API alone, in a process where
// no MCP server exists.
describe("the identity brief seam", () => {
  it("imports nothing from the mcp sdk or the server", () => {
    const source = readFileSync(new URL("./identity-brief.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/modelcontextprotocol/);
      expect(specifier).not.toMatch(/\.\/server\.js/);
      expect(specifier).not.toMatch(/\.\/identity\.js/);
      expect(specifier).not.toMatch(/\.\/config\.js/);
    }
  });
});
```

- [ ] **Step 2: Run it and verify it passes**

Run: `cd ts-sdk-repro && npm test -- hook-seam`
Expected: PASS. If it fails, Task 5 leaked a dependency — fix `identity-brief.ts`
rather than relaxing this test.

- [ ] **Step 3: Write the single entry point**

Create `ts-sdk-repro/scripts/run.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_ROOT}"
export AGENT_COLLAB_API_BASE_URL="${AGENT_COLLAB_API_BASE_URL:-http://127.0.0.1:8060}"
# No name and no avatar: the server proposes one and the agent may choose its
# own. Channel enablement still has to be opted into, because claiming a
# delivery destroys it for every other host and only a session launched with
# development channels can receive the wake.
export AGENT_COLLAB_MCP_CHANNEL_ENABLED="${AGENT_COLLAB_MCP_CHANNEL_ENABLED:-false}"
exec ./node_modules/.bin/tsx src/server.ts
```

Run: `chmod +x ts-sdk-repro/scripts/run.sh`

- [ ] **Step 4: Seed the roster for the identities that already exist**

Write `~/.agent-collab/identities.json` by hand so wren and dex keep their names
rather than coming up provisional. Get the handles and the slots first:

```bash
curl -s http://127.0.0.1:8060/identities | python3 -m json.tool
cd ts-sdk-repro && node -e '
  const { deriveSlot } = await import("./dist/slot.js");
  console.log("claude-code:", deriveSlot(process.cwd(), "claude-code"));
  console.log("codex:", deriveSlot(process.cwd(), "codex"));
' --input-type=module
```

Then write the file with those slot keys mapped to those handles, under your API
base URL, in the shape Task 2's tests round-trip.

- [ ] **Step 5: Delete the old scripts**

```bash
git rm ts-sdk-repro/scripts/run-wren.sh ts-sdk-repro/scripts/run-codex.sh \
       ts-sdk-repro/scripts/run-claude-code-runtime.sh \
       ts-sdk-repro/scripts/run-claude-code-consumer.sh \
       ts-sdk-repro/scripts/run-codex-rpc-runtime.sh \
       ts-sdk-repro/scripts/run-codex-rpc-consumer.sh \
       ts-sdk-repro/scripts/run-codex-rpc-heartbeat.sh
```

The five runtime and consumer scripts are covered by the `npm run` scripts
already in `package.json`; point the README at those.

- [ ] **Step 6: Update the docs**

In `README.md`: replace the two-script block under "MCP Adapter" with
`./ts-sdk-repro/scripts/run.sh`, update the Codex TOML example to point at it,
delete `AGENT_COLLAB_MCP_AGENT_NAME` and `AGENT_COLLAB_MCP_AVATAR` from the
Configuration list, and rewrite the `run-wren.sh` sentence under "Waking a
session with the channel" to refer to `AGENT_COLLAB_MCP_CHANNEL_ENABLED` on the
single script. Add a short section describing `~/.agent-collab/identities.json`,
that it is human-editable, and that a handle can be recovered from
`GET /identities` if the file is lost.

Remove the same two variables from `.env.example`.

- [ ] **Step 7: Run everything**

```bash
uv run pytest
cd ts-sdk-repro && npm run typecheck && npm test && npm run build && cd ..
cd frontend && npm test && npm run build && cd ..
cd bridge-daemon && npm test && npm run build && cd ..
```

Expected: all PASS.

- [ ] **Step 8: Verify the flows by hand**

With the API running:

1. **Remembered slot.** `./ts-sdk-repro/scripts/run.sh` from this repo under
   Claude Code comes up as wren, with no prompt and no provisional name.
2. **New slot.** Run it from a different directory. It comes up provisional with
   a proposed name, is visible in presence, and `whoami` reports the roster
   including wren.
3. **Choosing.** `choose_identity` with a free name claims it; restart and
   confirm the name persists.
4. **Adoption.** With wren's server stopped, from the new slot call
   `choose_identity({ name: "wren" })` — confirm it returns the preview rather
   than adopting. Call again with `adopt: true` and confirm the handle and inbox
   transfer.
5. **Live refusal.** With wren's server running, the same call is refused.

- [ ] **Step 9: Commit**

```bash
git add -A ts-sdk-repro README.md .env.example
git commit -m "feat: replace the per-agent launch scripts with one entry point"
```

---

## Done when

- `ls ts-sdk-repro/scripts/run-*.sh` finds nothing.
- `grep -rn "AGENT_COLLAB_MCP_AGENT_NAME\|AGENT_COLLAB_MCP_AVATAR" .` finds nothing outside `CHANGELOG.md`.
- A fresh workspace comes up with a proposed name, live and visible, without any configuration.
- `choose_identity` claims, renames, previews adoption, adopts on confirmation, and refuses a live holder.
- `hook-seam.test.ts` passes, so the `SessionStart` hook remains a thin CLI wrapper.
- The `CHANNEL_INSTRUCTIONS` golden test still passes byte-identical.

## Not in this plan

The `SessionStart` hook itself, plugin packaging, and the three skills in
`docs/skills-and-plugins-fit-notes.md` — a follow-on spec. Keypair identity, if
this ever leaves a single trusted machine.
