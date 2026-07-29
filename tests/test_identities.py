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
