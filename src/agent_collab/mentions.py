import re

from agent_collab.constants import ATTENTION_REASON_BROADCAST_MENTION, ATTENTION_REASON_TARGETED_MENTION
from agent_collab.models import AttentionReason, MessageAuthor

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
    author: MessageAuthor,
    mentions: list[str],
    has_broadcast: bool,
    candidate_agents: set[str],
) -> dict[MessageAuthor, AttentionReason]:
    targets: dict[MessageAuthor, AttentionReason] = {}
    normalized_author = author.strip().lower()
    normalized_agents = {agent.strip().lower() for agent in candidate_agents if agent and agent.strip().lower() != "system"}
    if has_broadcast:
        for agent in normalized_agents:
            if agent != normalized_author:
                targets[agent] = ATTENTION_REASON_BROADCAST_MENTION
    for mention in mentions:
        if mention and mention != "system" and mention != normalized_author:
            targets[mention] = ATTENTION_REASON_TARGETED_MENTION
    return targets
