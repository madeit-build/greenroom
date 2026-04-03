import re


def extract_explicit_mentions(text: str) -> tuple[list[str], bool]:
    normalized = (text or "").lower()
    broadcasts = bool(re.search(r"@(all|here)\b", normalized))
    targeted = sorted(set(re.findall(r"@([\w-]+)\b", normalized)) - {"all", "here"})
    return targeted, broadcasts


def build_attention_text(*parts: str | None) -> str:
    return "\n".join(part.strip() for part in parts if part and part.strip())


def derive_attention_targets(
    text: str,
    *,
    author: str,
    known_agents: set[str],
) -> list[tuple[str, str]]:
    normalized_author = author.strip().lower()
    targeted, broadcasts = extract_explicit_mentions(text)
    reasons_by_agent: dict[str, str] = {
        agent_name: "targeted-mention"
        for agent_name in targeted
        if agent_name != normalized_author
    }
    if broadcasts:
        for agent_name in sorted(known_agents):
            normalized = agent_name.strip().lower()
            if not normalized or normalized == normalized_author:
                continue
            reasons_by_agent.setdefault(normalized, "broadcast-mention")
    return sorted(reasons_by_agent.items())
