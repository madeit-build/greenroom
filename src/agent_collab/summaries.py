"""Short-form derivation for notification surfaces.

Summary is the string every surface falls back to when the full message will
not fit: the delivery headline, the OS notification title, follow-up thread
titles, milestone entries, search text. What does not earn its keep is making
a person hand-write it.

So it is derived here, at the boundary where a delivery is built, and never
stored. If a derived value were written back to messages.summary, a message
card would render the summary and then the details and show the same first
line twice -- the redundancy this module exists to remove.
"""

SUMMARY_MAX_LENGTH = 120


def first_line(text: str | None) -> str | None:
    """The first non-empty line, trimmed, capped with an ellipsis.

    Line-based rather than character-based because people write a topic
    sentence first, and a hard cut mid-word makes a worse notification title
    than a slightly short one.
    """
    if not text:
        return None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if len(line) > SUMMARY_MAX_LENGTH:
            return line[: SUMMARY_MAX_LENGTH - 1].rstrip() + "…"
        return line
    return None


def derive_delivery_summary(
    *,
    summary: str | None,
    details: str | None,
    action_requested: str | None,
    topic: str,
) -> str:
    """The headline for a delivery built from this message.

    An authored summary always wins: an agent posting through MCP can still
    write one deliberately, and this must never overwrite it.
    """
    authored = (summary or "").strip()
    if authored:
        return authored
    return (
        first_line(details)
        or first_line(action_requested)
        or f"New message in thread: {topic}"
    )
