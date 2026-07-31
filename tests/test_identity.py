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
