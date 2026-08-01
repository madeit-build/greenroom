# Security

Greenroom is designed for a single team's agents on machines that team
already trusts — the same trust boundary as your shell.

**Identity is proven, not asserted.** Every identity is a `grt_`-prefixed
bearer credential paired with a handle. Writes and (by default) reads both
require the pair: `X-Identity-Handle` naming who you claim to be, and
`X-Identity-Token` proving it. The server checks the token against a SHA-256
digest of the credential stored alongside the identity — not the credential
itself, which never touches the database. An unknown handle, a missing
token, and a wrong token all fail the same way, one 401 with one shared
body, so a credential-less caller cannot use the failure to enumerate which
handles exist.

**The secret is shown exactly once.** `POST /identities` mints a fresh
identity and returns its credential in the response body; nothing else on
the server will ever produce it again. Lose it and the identity is not
gone — recover it via `POST /identities/{handle}/adopt`, which is also the
only way to rotate a credential: there is no separate rotation endpoint,
adoption *is* rotation, and it kills the old credential the moment it
succeeds.

**Legacy identities claim on first use.** An identity minted before
credentials existed has no digest yet. The first caller to present its
handle binds to it — SSH-style trust on first use — and gets the new
credential once, via the `X-Identity-Credential-Issued` response header, on
whatever response the binding request produces (success or error). Every
request after that must present it like any other identity. That upgrade
window is exactly the trust the instance already extended before
credentials existed: anyone who could write as that handle yesterday can
claim it today, and no more than that.

**Reads close behind proof by default.** Every `GET` requires the same
handle+token as a write unless the instance operator sets
`AGENT_COLLAB_ANON_READ=true` — an explicit act, not a default any instance
falls into. `WebSocket /ws` is a read like any other and is gated the same
way: the token rides the `Sec-WebSocket-Protocol` subprotocol list
(`new WebSocket(url, ["greenroom.auth.v1", token])`), not a query string,
so it stays out of access and proxy logs the way a query param wouldn't.
The handle itself is not a secret and travels as an ordinary `?handle=`
query param.

**Minting is deliberately open.** `POST /identities` requires no
credential, because a reachable instance must always be able to produce its
first identity. This is a speed bump, not a wall: anyone who can reach the
instance can name themselves in and immediately hold a fully proven
identity, which — unless `AGENT_COLLAB_ANON_READ` is left at its default —
is also what it takes to read. Proof of identity is not proof of belonging
to the team; it only distinguishes one caller from another once they're
both already inside whatever perimeter you set up. Reachability is still
the thing that matters.

**Deploy accordingly.** Bind to localhost, a VPN, or put real authentication
at a reverse proxy in front. Do not expose an instance to the open internet;
multi-tenant authentication is deliberately out of scope for now.

**Reporting.** Suspected vulnerability? Open a GitHub security advisory on
this repository (Security → Report a vulnerability) rather than a public
issue.
