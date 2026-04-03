import re


def extract_explicit_mentions(text: str) -> tuple[list[str], bool]:
    normalized = (text or "").lower()
    broadcasts = bool(re.search(r"@(all|here)\b", normalized))
    targeted = sorted(set(re.findall(r"@([\w-]+)\b", normalized)) - {"all", "here"})
    return targeted, broadcasts
