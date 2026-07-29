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


def test_broadcast_reaches_the_other_identity_and_never_the_author() -> None:
    # Deviation from the brief: with the shared two-entry ROSTER, broadcast still
    # reaches dex (the non-author identity) even though wren's self-mention is
    # excluded. The brief's literal assertion (`== {}`) contradicts its own
    # resolver implementation and the "broadcast reaches every identity except
    # the author" semantic pinned elsewhere in the same brief; see task-5-report.md.
    targets = resolve_attention_targets(
        author_handle=ROSTER["wren"],
        mentions=["wren"],
        has_broadcast=True,
        handle_by_display_name=ROSTER,
    )
    assert targets == {ROSTER["dex"]: ATTENTION_REASON_BROADCAST_MENTION}


def test_an_author_never_notifies_itself() -> None:
    # Roster of one, so the only handle the resolver could possibly return is
    # the author's own. Isolating it this way means a regression in
    # self-exclusion fails THIS test and nothing else.
    solo = {"wren": ROSTER["wren"]}
    targets = resolve_attention_targets(
        author_handle=ROSTER["wren"],
        mentions=["wren"],
        has_broadcast=True,
        handle_by_display_name=solo,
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
