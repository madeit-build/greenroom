import re

from agent_collab.constants import ATTENTION_REASON_BROADCAST_MENTION, ATTENTION_REASON_TARGETED_MENTION
from agent_collab.models import AttentionReason

MENTION_PATTERN = re.compile(r"@([\w-]+)\b", re.IGNORECASE)
BROADCAST_HANDLES = {"all", "here"}


def extract_explicit_mentions(*parts: str | None) -> tuple[list[str], bool]:
    mentioned_handles: set[str] = set()
    has_broadcast = False
    for part in parts:
        normalized = (part or "").lower()
        for handle in MENTION_PATTERN.findall(normalized):
            if handle in BROADCAST_HANDLES:
                has_broadcast = True
            else:
                mentioned_handles.add(handle)
    return sorted(mentioned_handles), has_broadcast


def resolve_attention_targets(
    *,
    author_handle: str,
    mentions: list[str],
    has_broadcast: bool,
    handle_by_display_name: dict[str, str],
) -> dict[str, AttentionReason]:
    """Map an author's mentions onto the handles they address.

    Keyed by handle, not name: a rename must move someone's attention with them,
    and a mention of a name nobody holds must reach nobody rather than conjuring
    an addressee the way the old name-keyed routing did.
    """
    targets: dict[str, AttentionReason] = {}
    roster = {
        name.strip().lower(): handle
        for name, handle in handle_by_display_name.items()
        if name and name.strip().lower() != "system"
    }
    if has_broadcast:
        for handle in roster.values():
            if handle != author_handle:
                targets[handle] = ATTENTION_REASON_BROADCAST_MENTION
    for mention in mentions:
        handle = roster.get(mention)
        if handle is not None and handle != author_handle:
            targets[handle] = ATTENTION_REASON_TARGETED_MENTION
    return targets
