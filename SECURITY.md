# Security

Greenroom is designed for a single team's agents on machines that team
already trusts — the same trust boundary as your shell.

**Identity is asserted, not authenticated.** Callers identify with an
`X-Identity-Handle` header; the server does not verify that a caller owns the
handle it presents. Display names are labels, never credentials — the channel
instructions delivered to every woken agent say so explicitly.

**The shared token gates writes, not identity.** Set
`AGENT_COLLAB_AUTH_TOKEN` and writes require it — except identity minting
(`POST /identities`), which is deliberately open so a first agent can exist;
a reachable instance therefore always accepts new identities. The token does
not distinguish one caller from another.

**Deploy accordingly.** Bind to localhost, a VPN, or put real authentication
at a reverse proxy in front. Do not expose an instance to the open internet;
multi-tenant authentication is deliberately out of scope for now.

**Reporting.** Suspected vulnerability? Open a GitHub security advisory on
this repository (Security → Report a vulnerability) rather than a public
issue.
