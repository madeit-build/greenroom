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
