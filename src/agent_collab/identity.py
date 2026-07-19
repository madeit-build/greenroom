def _normalize_author(author: str) -> str:
    normalized = author.strip().lower()
    if not normalized:
        raise ValueError("author must be a non-empty string")
    return normalized
