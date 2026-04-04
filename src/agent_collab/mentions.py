import re

from agent_collab.models import KNOWN_AGENT_NAMES, MessageAuthor

MENTION_PATTERN = re.compile(r"(?<![\w@])@([a-z0-9_-]+)", re.IGNORECASE)
BROADCAST_HANDLES = {"all", "here"}


def extract_explicit_mentions(*parts: str | None) -> set[str]:
    mentions: set[str] = set()
    for part in parts:
        if not part:
            continue
        for match in MENTION_PATTERN.finditer(part):
            mentions.add(match.group(1).lower())
    return mentions


def resolve_attention_targets(
    *,
    author: MessageAuthor,
    mentions: set[str],
) -> dict[MessageAuthor, str]:
    targets: dict[MessageAuthor, str] = {}
    normalized_agents = {agent for agent in KNOWN_AGENT_NAMES if agent != "system"}
    if mentions & BROADCAST_HANDLES:
        for agent in normalized_agents:
            if agent != author:
                targets[agent] = "broadcast-mention"
    for mention in mentions:
        if mention in normalized_agents and mention != author:
            targets[mention] = "targeted-mention"
    return targets
