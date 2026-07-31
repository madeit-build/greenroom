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

    # The pool is effectively exhausted. Widen it with a suffix -- and keep
    # checking, because the suffixed names are drawn from a finite space too and
    # earlier fallbacks are already in `taken`. mint_identity raises
    # DisplayNameTakenError on a collision, so an unchecked "this cannot
    # collide" would surface as minting failing at random.
    for width in (2, 4, 8):
        for _ in range(200):
            candidate = (
                f"{secrets.choice(ADJECTIVES)}-{secrets.choice(NOUNS)}-{secrets.token_hex(width)}"
            )
            if candidate not in normalized:
                return candidate

    # 2^64 of suffix space against a roster that also holds every shorter form:
    # unreachable short of a deliberately poisoned table. Fail loudly rather
    # than return a name the caller will only discover is taken on INSERT.
    raise RuntimeError(
        f"Could not propose an unused display name against {len(normalized)} taken names."
    )
