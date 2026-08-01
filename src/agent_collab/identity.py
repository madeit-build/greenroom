import hashlib
import re
import secrets

# The mention grammar is the naming grammar. mentions.py matches @([\w-]+)\b, so
# a name that fails this pattern is a name nobody can address. Enforced here, at
# the only point where a name enters the system.
DISPLAY_NAME_PATTERN = re.compile(r"[\w-]+")

# `all` and `here` are BROADCAST_HANDLES in mentions.py; `system` is excluded
# from attention routing there. An identity holding one of these would be
# unreachable in a way that looks like a routing bug.
RESERVED_DISPLAY_NAMES = frozenset({"all", "here", "system"})

HANDLE_PREFIX = "agt_"
HANDLE_HEX_LENGTH = 16


class InvalidDisplayNameError(ValueError):
    """A display name that could never be mentioned, or that is reserved."""


def new_handle() -> str:
    return HANDLE_PREFIX + secrets.token_hex(HANDLE_HEX_LENGTH // 2)


def normalize_display_name(value: str) -> str:
    normalized = value.strip().lower()
    if not normalized:
        raise InvalidDisplayNameError("A display name must be a non-empty string.")
    if not DISPLAY_NAME_PATTERN.fullmatch(normalized):
        raise InvalidDisplayNameError(
            f"{normalized!r} cannot be mentioned. A display name may contain only "
            "letters, digits, underscores, and hyphens."
        )
    if normalized in RESERVED_DISPLAY_NAMES:
        raise InvalidDisplayNameError(
            f"{normalized!r} is reserved. Reserved names: "
            f"{', '.join(sorted(RESERVED_DISPLAY_NAMES))}."
        )
    return normalized


_UNMENTIONABLE_RUN = re.compile(r"[^\w-]+")


def legacy_name_substitute(name: str, taken: set[str]) -> str:
    """Derive a mentionable, non-reserved display name for a legacy name that
    `normalize_display_name` refuses.

    Only the one-way `agent_name` -> `agent_handle` migration may use this.
    Refusing the name is not an option there: the row already exists and still
    owns routing state, so a legacy `system`, `all`, `here`, or `my agent` has
    to become *some* addressable identity rather than either crashing the
    migration or being minted as-is (which produced identities that collected
    undrainable attention rows, or that `MENTION_PATTERN` could never match).

    Deterministic -- the same legacy name against the same `taken` set always
    produces the same answer -- and guaranteed not to collide with anything in
    `taken`. Every result satisfies `normalize_display_name`.
    """
    base = _UNMENTIONABLE_RUN.sub("-", name.strip().lower()).strip("-")
    if not base or base in RESERVED_DISPLAY_NAMES:
        # A reserved name cannot simply be kept and an all-punctuation name
        # leaves nothing to keep, so both need a disambiguator. It is derived
        # from the original name rather than from a counter so that the answer
        # does not depend on the order names happen to be visited in.
        digest = hashlib.sha256(name.encode("utf-8")).hexdigest()[:8]
        base = f"{base or 'legacy'}-{digest}"
    candidate = base
    suffix = 2
    while candidate in taken or candidate in RESERVED_DISPLAY_NAMES:
        candidate = f"{base}-{suffix}"
        suffix += 1
    return candidate


AVATAR_MAX_LENGTH = 8
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]+")


def normalize_avatar(value: str | None) -> str | None:
    """Strip and bound an avatar rather than rejecting it.

    Same posture as the meta sanitiser in src/mcp-server/src/channel.ts: a mangled
    avatar is still an avatar, and losing a character costs less than refusing
    the whole identity. Eight characters is generous enough for a multi-codepoint
    emoji and short enough to stay a badge.
    """
    if value is None:
        return None
    cleaned = _CONTROL_CHARACTERS.sub("", value).strip()[:AVATAR_MAX_LENGTH]
    return cleaned or None


def _normalize_author(author: str) -> str:
    normalized = author.strip().lower()
    if not normalized:
        raise ValueError("author must be a non-empty string")
    return normalized
