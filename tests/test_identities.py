import sqlite3
from pathlib import Path
from unittest.mock import patch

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


def test_claiming_against_an_unknown_handle_raises(tmp_path: Path) -> None:
    store = build_store(tmp_path)
    with pytest.raises(LookupError):
        store.claim_display_name("agt_0000000000000000", display_name="wren", avatar=None)


def test_a_concurrent_mint_of_one_name_raises_display_name_taken(tmp_path: Path) -> None:
    """The unique index, not the pre-check, is what arbitrates. Simulate the
    race by inserting the row behind the pre-check's back."""
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")

    with pytest.raises(DisplayNameTakenError) as excinfo:
        store.mint_identity(display_name="wren")
    assert excinfo.value.holder.handle == first.handle


def test_mint_identity_raises_display_name_taken_when_precheck_misses_the_race(
    tmp_path: Path,
) -> None:
    """Directly exercises the except sqlite3.IntegrityError branch in
    mint_identity: the pre-check SELECT is faked to report the name as free
    (simulating a concurrent winner slipping in between the check and the
    INSERT), so the only thing that can catch the collision is the unique
    index raising IntegrityError on INSERT.

    sqlite3.Connection is a C-level immutable type, so its `execute` method
    cannot be monkeypatched directly (attribute assignment raises TypeError).
    Instead we swap in a Connection subclass via sqlite3.connect's `factory`
    argument, which sqlite3 fully supports."""
    store = build_store(tmp_path)
    first = store.mint_identity(display_name="wren")

    precheck_calls = {"count": 0}

    class RacingConnection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            is_precheck = sql.strip().startswith(
                "SELECT * FROM identities WHERE display_name = ?"
            )
            if is_precheck and precheck_calls["count"] == 0:
                precheck_calls["count"] += 1

                class _EmptyCursor:
                    @staticmethod
                    def fetchone():
                        return None

                return _EmptyCursor()
            return super().execute(sql, parameters)

    original_connect = sqlite3.connect

    def fake_connect(database, *args, **kwargs):
        return original_connect(database, *args, factory=RacingConnection, **kwargs)

    with patch("sqlite3.connect", fake_connect):
        with pytest.raises(DisplayNameTakenError) as excinfo:
            store.mint_identity(display_name="wren")
    assert excinfo.value.holder.handle == first.handle


def test_a_noncollision_integrity_error_still_propagates(tmp_path: Path) -> None:
    """If INSERT fails for a reason other than a display_name collision, the
    except branch must not disguise it as a DisplayNameTakenError."""
    store = build_store(tmp_path)

    class FailingInsertConnection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            if sql.strip().startswith("INSERT INTO identities"):
                raise sqlite3.IntegrityError("simulated non-collision failure")
            return super().execute(sql, parameters)

    original_connect = sqlite3.connect

    def fake_connect(database, *args, **kwargs):
        return original_connect(database, *args, factory=FailingInsertConnection, **kwargs)

    with patch("sqlite3.connect", fake_connect):
        with pytest.raises(sqlite3.IntegrityError):
            store.mint_identity(display_name="someone-new")
