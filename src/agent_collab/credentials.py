"""Identity credentials: a name you choose, a key you keep.

The secret is high-entropy random, not a password, so the at-rest form is a
plain SHA-256 digest -- no salt or KDF; offline attack of the digest is not
the threat model. The secret is shown exactly once, at issue time. Nothing
in this module touches storage or HTTP: issue and verify, that is all.
"""

import hashlib
import hmac
import secrets

SECRET_PREFIX = "grt_"


def issue() -> tuple[str, str]:
    """A fresh (secret, digest) pair. The secret is shown once; store the digest."""
    secret = SECRET_PREFIX + secrets.token_urlsafe(32)
    return secret, digest_of(secret)


def digest_of(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def matches(secret: str, stored_digest: str | None) -> bool:
    """Constant-time check. An unclaimed identity (None digest) matches nothing."""
    if stored_digest is None:
        return False
    return hmac.compare_digest(digest_of(secret), stored_digest)
