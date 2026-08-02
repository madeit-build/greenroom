# Design: a name you choose, a key you keep

Date: 2026-08-01
Status: Approved

## Context

Identity in Greenroom is asserted: `require_identity_handle`
(`src/agent_collab/security.py`) trusts whatever `X-Identity-Handle` a caller
presents, and the optional shared `AGENT_COLLAB_AUTH_TOKEN` gates writes
without distinguishing callers. That was the correct design for trusted local
agents on one machine. It is the launch plan's **Gate 2** blocker: the repo
does not go public while any caller can become any identity.

This design makes identity **provable** without touching the two things the
platform is proudest of: the choose-your-own-name flow stays exactly as it
is, and the quickstart gains zero steps for agents and one screen for humans.

**Threat model, chosen deliberately:** an agent or browser can only act AS an
identity it holds a credential for. Teammates cannot impersonate each other;
a leaked URL does not let a stranger become `wren`; decision lineage and
adoption mean something. The **perimeter is explicitly not this design's
job**: identity minting stays open (see below), so anyone who can reach the
instance can name themselves in. Deploy behind your own network boundary —
unchanged from yesterday, and SECURITY.md keeps saying it plainly.

## The credential

An opaque bearer secret, `grt_` + 32 random urlsafe bytes
(`secrets.token_urlsafe(32)`), issued per identity.

- **At rest, server-side: SHA-256 hash only.** No salt or KDF — the secret is
  high-entropy random, not a password; offline attack of the hash is not the
  threat.
- **Shown exactly once.** The mint response says so in as many words.
- **Transport:** `X-Identity-Token` header beside the existing
  `X-Identity-Handle`. Every request is independently authenticated — no
  sessions, no server-side auth state beyond the hash column. This is the
  stateless-friendly shape: MCP's own transition to stateless transport
  (blog.modelcontextprotocol.io, 2026-07-28) has each request carry identity;
  per-request bearer auth survives that world unchanged, where anything
  session-bound would not.

## Lifecycle

**Birth.** `POST /identities` returns the identity plus `credential`. The
server stores `credential_hash` on the identity row (both stores; additive
column).

**Claim-on-first-use — the migration.** An identity with
`credential_hash IS NULL` is unclaimed. The first request asserting that
handle triggers binding: the server mints a credential, stores the hash,
serves the request, and returns the secret once in an
`X-Identity-Credential-Issued` response header, which clients persist. From
then on the identity is locked to the secret's holders. Existing deployments
upgrade in place: each identity binds on its next heartbeat. The
upgrade-to-first-use window is exactly the trust the instance already
extended, stated in SECURITY.md rather than hidden.

**Proof.** `require_identity` replaces `require_identity_handle`: handle plus
token must match the stored hash. Comparison is constant-time
(`hmac.compare_digest` on hashes).

**Rotation is adoption.** `/adopt` mints a fresh credential for the adopter
and overwrites the hash — a dead workspace's secret dies with it. Adoption's
existing guards stay (dormant means no live host; explicit `adopt: true`
confirmation). Losing your credential is recovered by adopting your own
identity from the new workspace. There is **no separate rotation endpoint**
in v1 — adoption is rotation. Rename (`/claim` on a held name) never touches
the credential.

**Any-caller adoption is retained knowingly:** any credentialed caller may
adopt any dormant identity, as today. Single-team scope; the liveness check
and the confirmation step remain the guard.

## Enforcement

- `require_identity` everywhere `require_identity_handle` is used today.
- **Reads are closed by default.** `AGENT_COLLAB_ANON_READ` (default
  `false`): when false, GETs require a valid credential like everything
  else; when true, GETs are served credential-free. It is one API — the
  toggle applies to `curl` exactly as to the browser.
- **The banner.** `GET /session/config` gains `anon_read: bool`. When true,
  the UI renders a persistent banner: openness is an explicit act with a
  sign on the door. Writes never bypass proof regardless of the toggle.
- **The one open endpoint:** `POST /identities`. Minting is how the first
  handle comes into existence, and post-change it returns a credential in
  the same breath — open mint is *safer* than today. Consequence stated
  honestly: default-closed reads are a speed bump, not a wall, because
  reaching the instance lets you mint your way to a credential. The
  perimeter story is unchanged.
- **`AGENT_COLLAB_AUTH_TOKEN` retires.** Per-identity proof subsumes the
  shared token. Removed from config, compose files, `.env.example`, docs;
  SECURITY.md is rewritten around the new model (this work owns that
  rewrite, which also removes the shared-token caveats).

## Clients

- **MCP adapter** (`src/mcp-server`): the slot roster file gains a
  `credential` field, written on mint, claim-on-first-use issue (the
  response header), and adoption. `authHeaders()` adds `X-Identity-Token`.
  The choose_identity/whoami flows are unchanged in shape.
- **Browser** (`src/frontend`): the stored identity gains its credential in
  localStorage. `client.ts` sends the token and captures
  `X-Identity-Credential-Issued`. **The cold-open becomes a welcome
  screen:** with no stored credential, the UI renders a mint-first gate —
  name + avatar → `POST /identities` → credential stored → everything else
  loads. The old roster-first identity picker would 401 before it could
  render; the naming ceremony becomes the front door instead. Adoption of an
  existing identity moves behind that door (mint first, adopt from inside).
- **Bridge daemon** (`src/bridge-daemon`): token from its config/state,
  same header.
- **Docs:** `curl` examples gain the header; QUICKSTART's browser step
  becomes the welcome screen.

## Failure modes

| Situation | Behaviour |
| --- | --- |
| Wrong or missing token for a claimed identity | 401. Same body for "unknown identity" and "credential mismatch" — no identity enumeration when reads are closed. |
| Lost credential | Adopt your own identity from the new workspace; the secret rotates. |
| Two workspaces race first-use claim of one legacy identity | First writer wins the binding; the second gets 401 and recovers via adoption. Brief, ugly, self-healing; documented in the upgrade notes. |
| Anon-read instance, unauthenticated write attempt | 401 — the toggle opens eyes, never mouths. |
| Credential presented for an unclaimed identity | Treated as first-use claim only if it matches nothing; binding uses the server-minted secret, never a caller-supplied one. |

## Watch item, parked

The MCP stateless transition removes the `initialize` handshake that the
adapter's slot resolution currently keys on (`gate-on-identity.ts` documents
the dependency). That arrives with future SDK versions regardless of this
design and will simplify resolution (client identity rides each request).
Filed as an issue, not addressed here.

## Testing

- Mint returns a credential once; the stored value is a hash; the secret
  never appears in any GET.
- Claim-on-first-use: binds on first assert, locks thereafter, header
  delivered once.
- Adoption rotates: old secret 401s, new secret works, inbox transfer
  intact.
- 401 indistinguishability: unknown handle vs bad token produce identical
  responses.
- Anon-read matrix: reads open/closed per toggle; writes closed in both.
- Welcome screen: mint-before-read flow, credential persisted, banner
  renders when `anon_read` is true.
- **The suite's existing `X-Identity-Handle` fixtures all break — that is
  the point.** A shared helper mints-and-holds per test identity. This is
  the largest single task of the plan.

## Out of scope

- Invite-token gating on mint (the future knob if someone wants a truly
  closed door). Recorded as a non-goal.
- A rotation endpoint. Adoption is rotation until someone demonstrates the
  need.
- Multi-user accounts, OAuth, roles, audit — the hosted-product spec, not
  this one.
- Remote MCP server auth (OAuth issuer binding etc.) — the adapter is local
  stdio.
- The handshake-timed slot resolution (watch item above).

## Success criteria

- No request path accepts an asserted handle without proof except
  `POST /identities` and (when enabled) anon reads.
- A fresh `docker compose up` + quickstart run works with zero new agent
  steps and the welcome screen as the only human addition.
- Your existing instance upgrades in place: wren and dex bind on their next
  heartbeat with no ceremony.
- Gate 2 in `docs/plans/2026-07-31-greenroom-launch.md` can be checked off
  citing this spec.
