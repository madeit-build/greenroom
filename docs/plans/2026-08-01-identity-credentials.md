# Identity Credentials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Identity becomes provable: every identity holds a `grt_` bearer credential, hash at rest, shown once — with claim-on-first-use migration, adoption-as-rotation, and reads closed by default behind `AGENT_COLLAB_ANON_READ`.

**Architecture:** A pure credentials module issues and verifies secrets; `require_identity` replaces the asserted-handle dependency everywhere; three clients (MCP adapter, browser, bridge) carry the token and capture the one-time issue header. The browser's cold-open becomes a mint-first welcome screen because closed reads break the roster-first picker.

**Tech Stack:** FastAPI + Pydantic, SQLite/Postgres, TypeScript (MCP SDK adapter, React, bridge daemon).

**Source spec:** `docs/specs/2026-08-01-identity-credentials-design.md` (Status: Approved).

## Global Constraints

- **The secret format:** `"grt_" + secrets.token_urlsafe(32)`. At rest: SHA-256 hex digest only. Comparison: `hmac.compare_digest` on digests.
- **Shown exactly once** — at mint in the response body, or at first-use claim in the `X-Identity-Credential-Issued` response header. No GET ever returns a secret or a hash.
- **401 indistinguishability:** unknown handle and credential mismatch return the identical status and detail (`"Identity credentials required."`). No identity enumeration when reads are closed.
- **Open surface, complete list:** `POST /identities` (mint), `GET /session/config` (instance metadata — a plan-level refinement of the spec's "one open endpoint": the welcome screen and anon-read banner must render before any credential exists, and the endpoint carries no identity data), `GET /health` if it exists. Everything else requires proof, except GETs when `AGENT_COLLAB_ANON_READ=true`.
- **Writes never bypass proof**, whatever the anon-read toggle says.
- **`AGENT_COLLAB_AUTH_TOKEN` retires everywhere**: config, both compose files, `.env.example`, docs, client code, the `X-Agent-Token` header itself.
- **Headers:** `X-Identity-Handle` (unchanged) + `X-Identity-Token` (new). The issue header is `X-Identity-Credential-Issued`.
- **Suites at start:** backend 186 (`uv run pytest`, repo root), frontend 225 (`npm test` in `src/frontend`; typecheck `npx tsc -b` — bare `tsc --noEmit` is vacuous there), mcp-server 78, bridge 6. Conventional commits.
- **Do not touch** `CHANNEL_INSTRUCTIONS` / the `<channel source="agent-collab">` tag (`src/mcp-server/src/channel.ts`, golden test) or `agent-collab:*` localStorage key *prefixes* (adding NEW keys under that prefix is fine and expected).

---

## Task 1: The credential core (backend, additive — suite stays green)

**Files:**
- Create: `src/agent_collab/credentials.py`
- Modify: `src/agent_collab/models.py` (IdentityRecord ~line 225; new MintIdentityResponse)
- Modify: `src/agent_collab/store.py` (identities DDL ~line 380, `_ensure_columns`, `mint_identity` ~line 2187, identity row mapping)
- Modify: `src/agent_collab/postgres_store.py` (same three sites)
- Modify: `src/agent_collab/main.py` (`mint_identity` handler ~line 304)
- Test: `tests/test_credentials.py` (create)

**Interfaces:**
- Produces: `credentials.issue() -> tuple[str, str]` (secret, digest); `credentials.digest_of(secret: str) -> str`; `credentials.matches(secret: str, stored_digest: str | None) -> bool` (False when stored is None). Store methods: `mint_identity(..)` unchanged signature but rows carry `credential_hash`; new `store.set_identity_credential_hash(handle: str, digest: str) -> None` and `store.get_identity_credential_hash(handle: str) -> str | None`. API: `POST /identities` returns `MintIdentityResponse` = IdentityRecord fields + `credential: str`.
- Consumed by: Task 2 (verification + first-use), Task 3 (rotation).

- [ ] **Step 1: Write the failing tests**

Create `tests/test_credentials.py`:

```python
from pathlib import Path

from agent_collab import credentials
from agent_collab.store import CollaborationStore


def build_store(tmp_path: Path) -> CollaborationStore:
    return CollaborationStore(tmp_path / "agent-collab.sqlite3")


def test_issue_returns_prefixed_secret_and_its_digest() -> None:
    secret, digest = credentials.issue()
    assert secret.startswith("grt_")
    assert len(secret) > 40
    assert digest == credentials.digest_of(secret)
    assert credentials.matches(secret, digest)


def test_matches_is_false_for_wrong_secret_and_for_unclaimed() -> None:
    secret, digest = credentials.issue()
    other, _ = credentials.issue()
    assert not credentials.matches(other, digest)
    assert not credentials.matches(secret, None)


def test_minting_stores_a_hash_never_the_secret(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(display_name="wren", avatar="X")
    stored = store.get_identity_credential_hash(identity.handle)
    assert stored is not None
    assert not stored.startswith("grt_")  # a digest, not the secret
    # And the public identity record never carries either.
    public = store.get_identity(identity.handle)
    assert not hasattr(public, "credential_hash") or "credential" not in public.model_dump_json()


def test_set_and_get_credential_hash_round_trip(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity = store.mint_identity(provisional=True)
    _, digest = credentials.issue()
    store.set_identity_credential_hash(identity.handle, digest)
    assert store.get_identity_credential_hash(identity.handle) == digest
```

- [ ] **Step 2: Run to verify they fail**

Run: `uv run pytest tests/test_credentials.py -v`
Expected: FAIL — `No module named 'agent_collab.credentials'`.

- [ ] **Step 3: Write the module**

Create `src/agent_collab/credentials.py`:

```python
"""Identity credentials: a name you choose, a key you keep.

The secret is high-entropy random, not a password, so the at-rest form is a
plain SHA-256 digest -- no salt or KDF; offline attack of the digest is not
the threat model. The secret is shown exactly once, at issue time. Nothing
in this module touches storage or HTTP: issue and verify, that is all.
"""

import hashlib
import hmac
import secrets

SECRET_PREFIX = "grt_"


def issue() -> tuple[str, str]:
    """A fresh (secret, digest) pair. The secret is shown once; store the digest."""
    secret = SECRET_PREFIX + secrets.token_urlsafe(32)
    return secret, digest_of(secret)


def digest_of(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def matches(secret: str, stored_digest: str | None) -> bool:
    """Constant-time check. An unclaimed identity (None digest) matches nothing."""
    if stored_digest is None:
        return False
    return hmac.compare_digest(digest_of(secret), stored_digest)
```

- [ ] **Step 4: Carry the column through both stores**

`src/agent_collab/store.py`:
1. Identities DDL (~line 380): add `credential_hash TEXT` after `last_seen_slot TEXT`.
2. `_ensure_columns`: add the column-if-missing check for `identities.credential_hash`, copying the file's existing pattern exactly (`PRAGMA table_info` presence check + `ALTER TABLE identities ADD COLUMN credential_hash TEXT`).
3. `mint_identity`: call `credentials.issue()`, store the digest in the INSERT, and stash the secret on the return path — the store method's public return type stays `IdentityRecord`; add a parallel method the handler uses:

```python
    def mint_identity_with_credential(
        self, *, display_name: str | None = None, avatar: str | None = None, provisional: bool = False
    ) -> tuple[IdentityRecord, str]:
        """Mint plus the one-time secret. The plain mint_identity() keeps its
        signature for the many test call sites; it delegates here and drops
        the secret (those identities are claimed on first use like any other)."""
```

Concretely: `mint_identity_with_credential` does today's mint work plus `secret, digest = credentials.issue()` and writes `credential_hash=digest`. `mint_identity` delegates — `record, _ = self.mint_identity_with_credential(...); return record` — so **both paths always store a digest; only `mint_identity_with_credential` returns the secret.** Discarding the secret in the plain path is safe: a test-minted identity that needs proof uses Task 2's `mint_with_secret` helper (which overwrites the digest with one it holds), and a discarded secret just means nobody can claim that identity, which no existing test relies on.
4. `set_identity_credential_hash` / `get_identity_credential_hash`: one UPDATE, one SELECT, both trivial, both in the protocol declaration at the top of the file and in `postgres_store.py`.
5. `IdentityRecord` must NOT gain the hash — check the identity row mapping keeps `credential_hash` out of the model.

`src/agent_collab/postgres_store.py`: DDL gains `credential_hash TEXT`; migration block gains `ALTER TABLE identities ADD COLUMN IF NOT EXISTS credential_hash TEXT`; same two methods; same mint change.

- [ ] **Step 5: The mint endpoint returns the secret once**

`src/agent_collab/models.py`, after `IdentityRecord`:

```python
class MintIdentityResponse(IdentityRecord):
    # The one place a secret ever appears. The field name says what the UI
    # must say: this is shown once and never again.
    credential: str
```

`src/agent_collab/main.py` (~line 304):

```python
@app.post("/identities", response_model=MintIdentityResponse)
def mint_identity(request: MintIdentityRequest) -> MintIdentityResponse:
    record, secret = store.mint_identity_with_credential(
        display_name=request.display_name, avatar=request.avatar, provisional=request.provisional
    )
    return MintIdentityResponse(**record.model_dump(), credential=secret)
```

Match the real `MintIdentityRequest` field names at the call site — read the handler before editing; if it passes different arguments today, keep them.

- [ ] **Step 6: Run the new tests, then the whole suite**

Run: `uv run pytest tests/test_credentials.py -v` → PASS.
Run: `uv run pytest` → **186 + 4 = 190.** Nothing enforces yet; the suite must be untouched by this task. A failure here means the mint change leaked into behaviour — stop and fix before proceeding.

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab tests/test_credentials.py
git commit -m "feat: identities are born with a credential

grt_ secret shown once at mint, SHA-256 digest at rest, constant-time
verify. Nothing enforces yet -- this is the additive half."
```

---

## Task 2: Enforcement, first-use claim, anon-read (backend — the big one)

**Files:**
- Modify: `src/agent_collab/security.py` (full rewrite of its one function)
- Modify: `src/agent_collab/config.py` (drop `AUTH_TOKEN`, add `ANON_READ`)
- Modify: `src/agent_collab/main.py` (`resolve_identity_handle` ~line 160-178; `/session/config` handler; every GET's auth posture)
- Create: `tests/conftest.py` (the mint-and-hold helper every test uses)
- Test: `tests/test_credentials.py` (append), every existing test file (mechanical fixture sweep)

**Interfaces:**
- Consumes: `credentials.matches`, `store.get_identity_credential_hash`, `store.set_identity_credential_hash`, `credentials.issue` (Task 1).
- Produces: `require_identity(...) -> IdentityContext` dependency where `IdentityContext = tuple[str, str | None]` — no. Keep it simple and compatible: **`require_identity` returns the proven handle as `str`**, and sets the issue header via FastAPI `Response` when first-use claim fires. `ANON_READ: bool` in config. `SessionConfig` response gains `anon_read: bool`. Test helper: `mint_identity_with_secret(store, display_name=...) -> tuple[IdentityRecord, dict[str, str]]` returning ready-to-use headers.

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_credentials.py`:

```python
from unittest.mock import patch

from fastapi.testclient import TestClient

import agent_collab.main as main_module
from agent_collab.main import app
from tests.conftest import auth_headers_for, mint_with_secret


def test_a_write_with_the_right_secret_succeeds(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity, headers = mint_with_secret(store, display_name="wren")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            "/threads", json={"topic": "T", "summary": "S"}, headers=headers
        )
    assert response.status_code == 200


def test_wrong_secret_and_unknown_handle_are_indistinguishable(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    identity, headers = mint_with_secret(store, display_name="wren")
    bad_secret = dict(headers, **{"X-Identity-Token": "grt_wrong"})
    unknown = {"X-Identity-Handle": "agt_0000000000000000", "X-Identity-Token": "grt_wrong"}
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        r1 = client.post("/threads", json={"topic": "T", "summary": "S"}, headers=bad_secret)
        r2 = client.post("/threads", json={"topic": "T", "summary": "S"}, headers=unknown)
    assert r1.status_code == r2.status_code == 401
    assert r1.json() == r2.json()


def test_first_use_claims_an_unclaimed_identity_and_locks_it(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    # Legacy identity: minted, then hash cleared to simulate a pre-credential row.
    legacy = store.mint_identity(display_name="dex", avatar="Y")
    store.set_identity_credential_hash(legacy.handle, None)  # type: ignore[arg-type]
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        first = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle},
        )
        assert first.status_code == 200
        issued = first.headers.get("X-Identity-Credential-Issued")
        assert issued and issued.startswith("grt_")
        # Locked now: the same credential-less request 401s.
        second = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle},
        )
        assert second.status_code == 401
        # And the issued secret works.
        third = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers={"X-Identity-Handle": legacy.handle, "X-Identity-Token": issued},
        )
        assert third.status_code == 200


def test_reads_closed_by_default_open_under_anon_read(tmp_path: Path, monkeypatch) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        assert client.get("/threads").status_code == 401
        monkeypatch.setattr(main_module, "ANON_READ", True)
        assert client.get("/threads").status_code == 200
        # Eyes, never mouths:
        assert client.post(
            "/threads", json={"topic": "T", "summary": "S"}
        ).status_code == 401


def test_session_config_is_open_and_reports_anon_read(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.get("/session/config")
    assert response.status_code == 200
    assert response.json()["anon_read"] is False
```

Note `set_identity_credential_hash(handle, None)` — extend the Task 1 signature to `digest: str | None` so tests can simulate legacy rows (and so nothing else can un-claim by accident: grep that no production code path passes None).

- [ ] **Step 2: Write the conftest helper**

Create `tests/conftest.py`:

```python
"""Shared credential helpers. Every test that used to assert a bare
X-Identity-Handle now mints and holds -- that is the point of the feature."""

from agent_collab import credentials
from agent_collab.models import IdentityRecord
from agent_collab.store import CollaborationStore


def mint_with_secret(
    store: CollaborationStore, *, display_name: str | None = None, avatar: str | None = "X"
) -> tuple[IdentityRecord, dict[str, str]]:
    record = store.mint_identity(display_name=display_name, avatar=avatar)
    secret, digest = credentials.issue()
    store.set_identity_credential_hash(record.handle, digest)
    return record, auth_headers_for(record.handle, secret)


def auth_headers_for(handle: str, secret: str) -> dict[str, str]:
    return {"X-Identity-Handle": handle, "X-Identity-Token": secret}
```

(Overwriting the digest a `mint_identity` already stored is fine — the test holds the *new* secret.)

- [ ] **Step 3: Run to verify the new tests fail**

Run: `uv run pytest tests/test_credentials.py -v`
Expected: the Task 1 tests pass; every new one fails (no enforcement, no header, no `ANON_READ`).

- [ ] **Step 4: Rewrite the dependency**

`src/agent_collab/config.py`: delete the `AUTH_TOKEN` line; add:

```python
ANON_READ = os.getenv("AGENT_COLLAB_ANON_READ", "false").strip().lower() in {"1", "true", "yes"}
```

`src/agent_collab/security.py` becomes:

```python
from typing import Annotated

from fastapi import Header, HTTPException, Response, status

from agent_collab import credentials

CREDENTIALS_REQUIRED = "Identity credentials required."
ISSUE_HEADER = "X-Identity-Credential-Issued"


def _unauthorized() -> HTTPException:
    # One body for every failure mode: unknown handle, missing token, wrong
    # token. Distinguishing them would let a credential-less caller enumerate
    # which names exist while reads are closed.
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=CREDENTIALS_REQUIRED)


def prove_identity(
    store, response: Response, handle: str | None, token: str | None
) -> str:
    """The whole trust model. Handle must exist; token must match its digest.

    An identity with no digest yet is legacy from before credentials existed:
    the first caller to assert it gets bound to it (SSH-style trust on first
    use) and receives the secret once, in a response header. The window is
    exactly the trust the instance already extended before the upgrade.
    """
    if handle is None or not handle.strip():
        raise _unauthorized()
    handle = handle.strip()
    stored = store.get_identity_credential_hash_if_identity_exists(handle)
    if stored is _MISSING_IDENTITY:
        raise _unauthorized()
    if stored is None:
        secret, digest = credentials.issue()
        store.set_identity_credential_hash(handle, digest)
        response.headers[ISSUE_HEADER] = secret
        return handle
    if token is None or not credentials.matches(token, stored):
        raise _unauthorized()
    return handle
```

Where `get_identity_credential_hash_if_identity_exists` distinguishes "identity absent" from "identity present, unclaimed" — implement it in both stores returning a module-level `_MISSING_IDENTITY` sentinel (defined in `store.py`, imported here) vs `None` vs the digest. Three-state for the same reason `HolderLookup` in the adapter is a discriminated union: collapsing "no such identity" into "unclaimed" would let anyone CLAIM a nonexistent handle into existence.

The FastAPI wiring stays in `main.py`: rework `resolve_identity_handle` (~line 160) to call `prove_identity(store, response, x_identity_handle, x_identity_token)` — it already has the store in scope and gains `response: Response` plus the two `Header(...)` params. Its 404-for-unknown-handle behaviour is REPLACED by the 401 (indistinguishability beats the friendly hint; the hint text moves to SECURITY.md). Delete `require_identity_handle` from `security.py`'s public surface — `main.py` is its only importer.

**Reads:** every GET route currently taking no identity dependency gains one, gated:

```python
def require_read_access(
    response: Response,
    x_identity_handle: Annotated[str | None, Header(alias="X-Identity-Handle")] = None,
    x_identity_token: Annotated[str | None, Header(alias="X-Identity-Token")] = None,
) -> str | None:
    if ANON_READ:
        return None
    return prove_identity(store, response, x_identity_handle, x_identity_token)
```

Apply `Depends(require_read_access)` to every GET except `GET /session/config` (and `/health` if present). `GET /identities` is included — it closes. The `/session/config` handler adds `anon_read=ANON_READ` to its response model (`SessionConfig` in `models.py` gains `anon_read: bool`).

- [ ] **Step 5: The mechanical sweep**

Every existing test that sends `headers={"X-Identity-Handle": <handle>}` now fails with 401. The pattern, applied file by file:

Before:
```python
identity = store.mint_identity(display_name="wren", avatar="X")
...
headers={"X-Identity-Handle": identity.handle},
```
After:
```python
identity, wren_headers = mint_with_secret(store, display_name="wren")
...
headers=wren_headers,
```

Import `from tests.conftest import mint_with_secret` per file (pytest auto-discovers conftest fixtures but these are plain helpers — import them). GET-only tests without headers get headers too (reads are closed), or use `monkeypatch.setattr(main_module, "ANON_READ", True)` where the test's subject is unrelated to auth and adding headers would obscure it — prefer headers; use the monkeypatch sparingly and only in test files that are purely about read-side behaviour. Work through failures with `uv run pytest -x` until green.

- [ ] **Step 6: Run everything**

Run: `uv run pytest`
Expected: all green. Count will be 190 + the new enforcement tests. Record the number — it is the new baseline.

- [ ] **Step 7: Commit**

```bash
git add src/agent_collab tests
git commit -m "feat: identity is proven, not asserted

require_identity replaces the asserted handle everywhere: handle plus
token against the stored digest, constant-time, one 401 body for every
failure so names cannot be enumerated. Unclaimed legacy identities bind
to their first caller and receive the secret once in a response header.
Reads close behind AGENT_COLLAB_ANON_READ (default closed); writes never
bypass proof. The shared AUTH_TOKEN retires."
```

---

## Task 3: Adoption rotates the key

**Files:**
- Modify: `src/agent_collab/main.py` (the `/adopt` handler)
- Modify: `src/agent_collab/models.py` (adopt response gains the new credential)
- Test: `tests/test_credentials.py` (append)

**Interfaces:**
- Consumes: Task 1's `credentials.issue`, `set_identity_credential_hash`; Task 2's proof.
- Produces: `POST /identities/{handle}/adopt` returns `MintIdentityResponse` (the adopted identity + its NEW credential). The old secret is dead the moment adoption succeeds.

- [ ] **Step 1: Write the failing tests**

```python
def test_adoption_rotates_the_credential(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    dormant, old_headers = mint_with_secret(store, display_name="dex")
    adopter, adopter_headers = mint_with_secret(store, display_name="newcomer")
    with patch.object(main_module, "store", store):
        client = TestClient(app)
        response = client.post(
            f"/identities/{dormant.handle}/adopt", headers=adopter_headers
        )
        assert response.status_code == 200
        new_secret = response.json()["credential"]
        assert new_secret.startswith("grt_")
        # The dead workspace's key no longer opens the door.
        stale = client.post(
            "/threads", json={"topic": "T", "summary": "S"}, headers=old_headers
        )
        assert stale.status_code == 401
        # The adopter's new key does.
        fresh = client.post(
            "/threads", json={"topic": "T", "summary": "S"},
            headers=auth_headers_for(dormant.handle, new_secret),
        )
        assert fresh.status_code == 200
```

If the adopt route enforces a liveness guard that makes `dormant` non-adoptable in this setup (it was just minted — check whether mint registers presence), arrange dormancy the way `tests/test_adoption.py` already does — copy its pattern, do not invent one.

- [ ] **Step 2: Run to verify it fails** — `uv run pytest tests/test_credentials.py -k adoption -v` → FAIL (response has no `credential`).

- [ ] **Step 3: Implement**

In the `/adopt` handler: after the store adoption succeeds, `secret, digest = credentials.issue()`, `store.set_identity_credential_hash(adopted.handle, digest)`, and return `MintIdentityResponse(**adopted.model_dump(), credential=secret)`. Response model on the route decorator changes accordingly. Check `tests/test_adoption.py` for assertions on the old response shape and update them to expect the extra field.

- [ ] **Step 4: Run** `uv run pytest` → green. **Step 5: Commit**

```bash
git add src/agent_collab tests
git commit -m "feat: adoption rotates the credential

A dead workspace's secret dies with it; the adopter walks away with a
fresh one. Adoption is rotation -- there is no separate endpoint."
```

---

## Task 4: The MCP adapter holds its key

**Files:**
- Modify: `src/mcp-server/src/identity-file.ts` (credentials map)
- Modify: `src/mcp-server/src/api.ts` (token header; issue-header capture)
- Modify: `src/mcp-server/src/identity.ts` (resolution rework; the two raw fetches at ~107, ~117)
- Modify: `src/mcp-server/src/identity-brief.ts:51`, `src/mcp-server/src/register-identity-tools.ts:39,104,151` (raw fetches gain auth)
- Modify: `src/mcp-server/src/config.ts` (drop `AGENT_TOKEN`)
- Test: `src/mcp-server/src/identity-file.test.ts`, `api` behaviour via existing test harnesses

**Interfaces:**
- Consumes: mint returns `credential`; adopt returns `credential`; `X-Identity-Credential-Issued` may appear on any response.
- Produces: `readCredential(path, apiBaseUrl, handle) -> string | null`, `writeCredential(path, apiBaseUrl, handle, secret) -> void` in identity-file.ts; `authHeaders()` emits `X-Identity-Token` when a credential is held.

- [ ] **Step 1: Failing tests for the file layer**

Append to `identity-file.test.ts` (reuse its tmp-file pattern):

```ts
test("a credential round-trips per server and per handle", () => {
  const path = tmpFilePath();
  writeCredential(path, "http://a:8060", "agt_1", "grt_secret_a");
  writeCredential(path, "http://b:8060", "agt_1", "grt_secret_b");
  expect(readCredential(path, "http://a:8060", "agt_1")).toBe("grt_secret_a");
  expect(readCredential(path, "http://b:8060", "agt_1")).toBe("grt_secret_b");
  expect(readCredential(path, "http://a:8060", "agt_other")).toBeNull();
});
```

- [ ] **Step 2: Implement the file layer**

`ServerEntry` gains `credentials?: Record<string, string>` (handle → secret; optional so old files parse). `readCredential`/`writeCredential` follow the file's existing read-modify-write helpers and its failure posture (unreadable file degrades to null, never throws).

- [ ] **Step 3: Headers and capture**

`api.ts`: delete the `AGENT_TOKEN` import and block; `authHeaders()` adds `"X-Identity-Token": credential` when `currentCredential()` (new export from `identity.ts`, below) returns one. `apiFetch` checks every response for `X-Identity-Credential-Issued` and, when present, hands the secret to `identity.ts`'s `acceptIssuedCredential(secret)` before returning — that function stores it in memory and persists via `writeCredential`.

`config.ts`: remove `AGENT_TOKEN` (grep its other uses first; update `README`'s env list only if it still mentions it — operations.md is Task 6's).

- [ ] **Step 4: Resolution stops reading before it can knock**

`identity.ts` currently verifies a slot-remembered handle by fetching `/identities` — which now 401s pre-credential. Rework, preserving the resolution outcomes:

- **Remembered slot + stored credential:** resolve immediately from the file (no verify read). The first real call proves it; a 401 (credential revoked by adoption elsewhere) or 404-shaped failure triggers re-resolution to a fresh mint. A one-line diagnostic explains what happened.
- **Remembered slot, no credential (legacy):** resolve optimistically; the first authenticated-shaped call (the startup heartbeat) triggers server-side first-use claim, and `apiFetch`'s capture persists the issued secret. If the handle is dead instead → 401 → fall through to mint.
- **No slot memory:** mint (open endpoint), which now returns `credential` — persist both handle and secret, then proceed as today.

The two raw fetches in `identity.ts` (~107 GET, ~117 POST mint): the GET disappears with the optimistic rework or gains `authHeaders()` where a credential is already held; the mint POST stays credential-less (open) but its response parsing gains `credential`.

- [ ] **Step 5: The other raw fetch sites**

`identity-brief.ts:51` and `register-identity-tools.ts:151` (`findHolder`) add `{ headers: authHeaders() }` — both run post-resolution, a credential is held. `register-identity-tools.ts:39` (claim) and `:104` (adopt) already send `authHeaders()` content-typed — verify and extend; **adopt's response now carries `credential`: persist it via `acceptIssuedCredential` and include it in the `bind(...)` path** so the rotated secret is held immediately.

- [ ] **Step 6: Verify**

Run: `cd src/mcp-server && npm run typecheck && npm test && npm run build` — expect the suite green (78 + the new file-layer test; some register-identity-tools tests may need mint-response fixtures to gain `credential` — add the field, do not weaken assertions). The golden channel test must be untouched.

- [ ] **Step 7: Commit**

```bash
git add src/mcp-server
git commit -m "feat: the adapter keeps its key in the slot file

Mint and adoption persist the secret; every request carries it; the
one-time issue header is captured wherever it appears. Resolution stops
verifying by roster read -- it proves by using, and re-resolves on 401."
```

---

## Task 5: The browser's front door

**Files:**
- Modify: `src/frontend/src/lib/api/client.ts` (token header, issue capture)
- Modify: `src/frontend/src/identity.ts` (credential storage; resolver rework)
- Create: `src/frontend/src/features/welcome/WelcomeScreen.tsx` + test
- Modify: `src/frontend/src/App.tsx` (cold-open gate; banner)
- Test: existing suites sweep for the header rename

**Interfaces:**
- Consumes: mint response `credential`; `session/config.anon_read`; issue header.
- Produces: `Identity` type becomes `{ handle: string; credential: string | null }`; localStorage key `agent-collab:identityCredential` (new key under the existing prefix — allowed); `<WelcomeScreen onMinted={(identity) => void}>`.

- [ ] **Step 1: Failing tests**

`WelcomeScreen.test.tsx`:

```tsx
test("minting stores the credential and hands the identity up", async () => {
  const user = userEvent.setup();
  const onMinted = vi.fn();
  fetchMock.mockResponse(JSON.stringify({
    handle: "agt_1", display_name: "timmy", avatar: "T", provisional: false,
    created_at: "2026-08-01T00:00:00Z", credential: "grt_once",
  }));
  render(<WelcomeScreen onMinted={onMinted} />);
  await user.type(screen.getByLabelText(/name/i), "timmy");
  await user.click(screen.getByRole("button", { name: /enter/i }));
  expect(onMinted).toHaveBeenCalledWith(expect.objectContaining({ handle: "agt_1", credential: "grt_once" }));
  expect(window.localStorage.getItem("agent-collab:identityCredential")).toBe("grt_once");
});

test("the credential is never rendered", () => {
  render(<WelcomeScreen onMinted={() => {}} />);
  expect(screen.queryByText(/grt_/)).not.toBeInTheDocument();
});
```

Adapt the fetch-mocking to the repo's existing pattern (grep how `client.test.ts` mocks fetch; reuse it).

- [ ] **Step 2: Implement**

- `client.ts`: `identity?.credential` → `merged.set("X-Identity-Token", identity.credential)`; delete the `X-Agent-Token` line. After a successful fetch, `response.headers.get("X-Identity-Credential-Issued")` → persist to localStorage and update the in-memory identity (export a small `onCredentialIssued` hook the identity module registers; keep `client.ts` dependency-light).
- `identity.ts`: `IDENTITY_CREDENTIAL_KEY = "agent-collab:identityCredential"`; the resolver (`resolveIdentityHandle`) no longer verifies via `GET /identities` pre-credential — with a stored handle + credential it returns them and lets the first real request prove; with neither it signals "needs welcome".
- `App.tsx`: cold-open renders `<WelcomeScreen>` when no stored credential+handle; on mint, proceeds into the app. The banner: when `session/config.anon_read` is true render a persistent, dismiss-less strip — copy: **"This room is viewable by anyone who can reach it — writing still requires a held identity."** Adoption UI (the identity form in ContextDrawer) stays where it is — reachable only post-door, which is now structural.
- Sweep: `grep -rn "X-Agent-Token" src/frontend/src` → zero after; update the `client.test.ts` assertion seen at line 18 to the new header.

- [ ] **Step 3: Verify**

`cd src/frontend && npm test && npx tsc -b && npm run build` — all green, count recorded.

- [ ] **Step 4: Commit**

```bash
git add src/frontend
git commit -m "feat: the naming ceremony is the front door

No credential, no room: the cold-open mints before anything reads,
stores the once-shown secret, and the old roster-first picker retires.
Anon-read instances say so in a banner that does not dismiss."
```

---

## Task 6: The bridge, the docs, the retirement sweep

**Files:**
- Modify: `src/bridge-daemon/src/identity.ts:38` (+ its config for the credential)
- Modify: `SECURITY.md` (rewrite per spec), `QUICKSTART.md` (welcome step), `docs/operations.md` (curl headers, env list, AUTH_TOKEN removal), `.env.example`, `compose.yml`/`compose.example.yml` (drop AUTH_TOKEN lines if present)
- Test: bridge suite; docs link check

- [ ] **Step 1: Bridge**

`src/bridge-daemon/src/config.ts` gains `AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN` (optional); the roster fetch at `identity.ts:38` sends `X-Identity-Handle`/`X-Identity-Token` when configured, and the bridge README/operations section documents that a closed-reads instance requires it. Bridge suite stays green (its tests mock fetch — extend the mock to tolerate headers).

- [ ] **Step 2: Docs**

- `SECURITY.md`: rewrite to the spec's model — provable identity, once-shown secrets, hash at rest, claim-on-first-use window stated as "exactly the trust the instance already extended", the speed-bump-not-a-wall paragraph about open mint, anon-read as the explicit-act toggle, perimeter still your boundary. Delete every shared-token sentence.
- `QUICKSTART.md`: browser step becomes the welcome screen ("the room asks who you are; the key it hands you is shown once and kept by your browser"); agent steps unchanged — say so ("your agents mint their own keys; you will not see them").
- `docs/operations.md`: every `curl` example gains `-H "X-Identity-Token: grt_..."`; env-var list drops `AGENT_COLLAB_AUTH_TOKEN`, adds `AGENT_COLLAB_ANON_READ`; a short "Upgrading a pre-credential instance" subsection describes claim-on-first-use and the two-workspaces race (first binds, second adopts).
- `.env.example`: drop the AUTH_TOKEN line; add `AGENT_COLLAB_ANON_READ=false` with a one-line comment.
- Sweep: `grep -rn "AUTH_TOKEN\|X-Agent-Token" --include="*.py" --include="*.ts" --include="*.tsx" --include="*.md" --include="*.yml" --include="*.example" src tests docs *.md compose*.yml .env.example | grep -v "docs/plans\|docs/specs"` → empty.

- [ ] **Step 3: Commit**

```bash
git add src/bridge-daemon SECURITY.md QUICKSTART.md docs/operations.md .env.example compose.yml compose.example.yml
git commit -m "docs: the trust model tells the truth again

SECURITY.md describes proof instead of assertion, the quickstart gains
its front door, curl examples carry the key, and the shared token is
gone from every live surface."
```

---

## Task 7: Live verification and the gate

- [ ] **Step 1: All four suites** — backend, frontend (+`tsc -b` + build), mcp-server, bridge. Record counts.
- [ ] **Step 2: Live flow on a scratch DB.** Start the API fresh (scratch `AGENT_COLLAB_DB_PATH`); launch the adapter via `src/mcp-server/scripts/run.sh`; verify: fresh mint carries a credential into the slot file; restart resolves from the file without a roster read; a second workspace adopting the name rotates and the first gets 401 then re-resolves. Then the browser: welcome screen mints, threads load, `ANON_READ=true` restart shows the banner and serves credential-less GETs while rejecting writes. Script what is scriptable; report what was checked by hand.
- [ ] **Step 3: Upgrade rehearsal.** Copy the real `data/` sqlite to scratch, run the upgraded server, drive one legacy identity through a heartbeat, confirm the issue header fires once and the identity locks. **Do not touch the real `data/`.**
- [ ] **Step 4: File the watch-item issue** (from the spec): title "Slot resolution depends on the initialize handshake the MCP stateless transition removes", body pointing at `gate-on-identity.ts`'s comment and the 2026-07-28 MCP blog post, label `discussion`.
- [ ] **Step 5: Check off Gate 2.** Edit `docs/plans/2026-07-31-greenroom-launch.md`: mark the Gate 2 checkbox done citing `docs/specs/2026-08-01-identity-credentials-design.md`. Commit `docs: gate 2 clears — identity is proven`.

---

## Out of scope (spec's list, restated)

Invite-token mint gating · a rotation endpoint (adoption is rotation) · multi-user/OAuth/roles/audit · remote MCP server auth · the handshake-timed slot resolution (now a filed issue).
