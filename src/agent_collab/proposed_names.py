import secrets

# A proposed name is a real name, not an error state. `unnamed-a4f2` would make
# declining to choose look broken and pressure an agent into picking something
# fast; a name that reads fine leaves choosing a genuine act.
ADJECTIVES = (
    "quiet", "slate", "amber", "still", "bright", "hollow", "swift", "grave",
    "pale", "keen", "soft", "wry", "deep", "lean", "warm", "clear",
)
NOUNS = (
    "heron", "vireo", "marten", "sable", "kestrel", "otter", "finch", "hare",
    "raven", "lynx", "shrike", "ibis", "pika", "tern", "stoat", "wren",
)


def propose_display_name(taken: set[str]) -> str:
    normalized = {name.strip().lower() for name in taken}
    for _ in range(200):
        candidate = f"{secrets.choice(ADJECTIVES)}-{secrets.choice(NOUNS)}"
        if candidate not in normalized:
            return candidate
    # Exhausting 256 combinations 200 times running is not worth a retry loop;
    # fall back to something that cannot collide and is still mentionable.
    return f"{secrets.choice(ADJECTIVES)}-{secrets.choice(NOUNS)}-{secrets.token_hex(2)}"
