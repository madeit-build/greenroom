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
