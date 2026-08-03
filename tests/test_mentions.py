from agent_collab.constants import (
    ATTENTION_REASON_BROADCAST_MENTION,
    ATTENTION_REASON_TARGETED_MENTION,
)
from agent_collab.mentions import (
    extract_explicit_mentions,
    resolve_attention_targets,
    unresolved_mentions,
)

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


def test_a_mention_of_a_name_nobody_holds_is_reported_unresolved() -> None:
    assert unresolved_mentions(
        mentions=["nobody"], handle_by_display_name=ROSTER
    ) == ["nobody"]


def test_a_mention_that_lands_is_not_reported() -> None:
    assert unresolved_mentions(mentions=["wren"], handle_by_display_name=ROSTER) == []


def test_a_self_mention_is_not_reported_unresolved() -> None:
    # Deliberately not derived from resolve_attention_targets' output. A
    # self-mention resolves to a real identity and simply earns no delivery,
    # which is a different thing from naming someone who does not exist, and
    # telling an author "nobody holds that name" about their own name would be
    # a lie.
    assert unresolved_mentions(mentions=["wren"], handle_by_display_name={"wren": ROSTER["wren"]}) == []


def test_a_renamed_away_name_is_reported_unresolved() -> None:
    # The case that actually bit us: a mention composed against a name its
    # holder has since given up routes to nobody, silently.
    assert unresolved_mentions(
        mentions=["hollow-otter"], handle_by_display_name={"juniper": ROSTER["wren"]}
    ) == ["hollow-otter"]
