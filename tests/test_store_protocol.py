"""Name-level conformance between the store protocol and both implementations.

This proves only that every method the protocol declares exists on both store
classes, so a method added to one store and the protocol but not the other
fails here instead of in production. It does not check signatures, types, or
behaviour, and it never touches a postgres server: the postgres store's SQL is
still verified by reading alone.
"""

from typing import get_type_hints

from agent_collab.postgres_store import PostgresCollaborationStore
from agent_collab.store import CollaborationStore, CollaborationStoreProtocol


def protocol_method_names() -> set[str]:
    return {
        name
        for name in CollaborationStoreProtocol.__protocol_attrs__
        if callable(getattr(CollaborationStoreProtocol, name, None))
    }


def test_the_protocol_declares_methods() -> None:
    names = protocol_method_names()
    assert "decide_thread" in names
    assert "thread_lineage" in names
    assert "get_thread" in names


def test_both_stores_expose_every_protocol_method() -> None:
    for store_class in (CollaborationStore, PostgresCollaborationStore):
        missing = sorted(name for name in protocol_method_names() if not callable(getattr(store_class, name, None)))
        assert not missing, f"{store_class.__name__} is missing {missing}"


def test_get_thread_returns_a_thread_record_on_both_stores() -> None:
    for store_class in (CollaborationStore, PostgresCollaborationStore):
        assert get_type_hints(store_class.get_thread)["return"] == get_type_hints(
            CollaborationStoreProtocol.get_thread
        )["return"]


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
