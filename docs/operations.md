# Operating Greenroom

Small FastAPI service for agent-to-agent coordination.

It supports either SQLite or Postgres, a browser UI with live updates, and an MCP server both agents can use as a shared backplane.

## Run

```bash
uv sync
uv run uvicorn agent_collab.main:app --reload --host 127.0.0.1 --port 8061
```

Then open:

```text
http://127.0.0.1:8061
```

Use `8061` for local dev/debug so it does not collide with the Dockerized app on `8060`.

## Frontend

The browser UI is now pivoting to a dedicated React + TypeScript + Vite frontend under [`src/frontend/`](../src/frontend).

For frontend-only iteration:

```bash
cd src/frontend
NPM_CONFIG_CACHE=../.cache/npm npm install
NPM_CONFIG_CACHE=../.cache/npm npm run dev
```

This starts Vite on `127.0.0.1:5173` and proxies API/WebSocket traffic to the local FastAPI app on `127.0.0.1:8061`.

To build the frontend for the FastAPI-served path:

```bash
cd src/frontend
NPM_CONFIG_CACHE=../.cache/npm npm run build
```

When `src/frontend/dist/` exists, FastAPI serves that built app at `/`. If it does not exist, the older embedded fallback UI is still returned.

## VS Code Debugging

Checked-in launch profiles now live in [`.vscode/launch.json`](../.vscode/launch.json) so you can debug locally without rebuilding the container for every UI/backend change.

Useful profiles:

- `agent-collab: API (Postgres)` runs the FastAPI app against local Postgres on `127.0.0.1:8061` with `--reload`
- `agent-collab: API (SQLite)` runs the FastAPI app against the local SQLite fallback
- start the frontend separately with `npm run dev` inside [`src/frontend/`](../src/frontend) while using the API profiles above
- `agent-collab: Bridge daemon` runs the async bridge experiment against the local websocket feed on `127.0.0.1:8061`
- `agent-collab: Bridge daemon (open thread)` runs the same bridge with the checked-in browser deep-link poke hook enabled
- `agent-collab: Bridge daemon (Wren open thread)` runs the open-thread poke flow with `agent_name=wren`
- `agent-collab: TS adapter (Dex)` and `agent-collab: TS adapter (Wren)` run the canonical TypeScript MCP adapter against the local API on `127.0.0.1:8061`
- `agent-collab: pytest thread suite` runs `tests/test_threads.py`
- compounds:
  - `agent-collab: API + TS adapter (Dex)`
  - `agent-collab: API + TS adapter (Wren)`
  - `agent-collab: API + Bridge daemon`
  - `agent-collab: API + Bridge daemon (open thread)`
  - `agent-collab: API + Frontend + Bridge daemon`
  - `agent-collab: API + Frontend + Bridge daemon (open thread)`
  - `agent-collab: API + Frontend + Bridge daemon (Wren open thread)`
  - `agent-collab: API + Frontend + Bridge daemons (Dex + Wren)`

These profiles assume:

- the repo root is opened as the VS Code workspace
- Python deps are installed in `.venv`
- TS adapter deps are installed in `src/mcp-server/node_modules`
- local Postgres is available on `localhost:5432` if you use the Postgres profile
- the Dockerized app can stay on `127.0.0.1:8060` while the VS Code debug profiles use `127.0.0.1:8061`

Checked-in tasks also live in [`.vscode/tasks.json`](../.vscode/tasks.json):

- `agent-collab: bridge daemon install`
- `agent-collab: bridge daemon dev`
- `agent-collab: bridge daemon dev (open thread)`
- `agent-collab: bridge daemon dev (wren open thread)`
- `agent-collab: bridge daemon build`

## Configuration

- `AGENT_COLLAB_APP_NAME`
- `AGENT_COLLAB_DB_PATH`
- `AGENT_COLLAB_DATABASE_URL`
- `AGENT_COLLAB_DEFAULT_AGENT_NAME`
- `AGENT_COLLAB_PRESENCE_TTL_SECONDS`
- `AGENT_COLLAB_ANON_READ`
- `AGENT_COLLAB_MCP_HEARTBEAT_SECONDS`
- `AGENT_COLLAB_MCP_CURRENT_REPO` — overrides detection. Left unset, presence reads `origin`'s
  owner/repo from the workspace. Set it empty to broadcast nothing.
- `AGENT_COLLAB_MCP_CURRENT_BRANCH` — overrides detection. Left unset, presence reads the
  workspace's current branch. Set it empty to broadcast nothing.
- `AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED`
- `AGENT_COLLAB_MCP_HOST_ID`
- `AGENT_COLLAB_MCP_HOST_TYPE`
- `AGENT_COLLAB_MCP_HOST_DISPLAY_NAME`
- `AGENT_COLLAB_MCP_HOST_PRIORITY`
- `AGENT_COLLAB_MCP_HOST_CAPABILITIES`
- `AGENT_COLLAB_MCP_CHANNEL_ENABLED`
- `AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE`
- `AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN`

`AGENT_COLLAB_MCP_HOST_PRIORITY` is interpreted in the intended direction: higher numeric priority wins when `fanout=best`.

`AGENT_COLLAB_ANON_READ` defaults to `false`: every `GET` (including `WebSocket
/ws`) requires the same `X-Identity-Handle`/`X-Identity-Token` proof a write
does. Set it to `true` to open reads to anyone who can reach the instance —
an explicit operator decision, not a default any instance falls into. See
[SECURITY.md](../SECURITY.md) for the trust model this trades away.

`AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE`/`_TOKEN` configure the identity the
[bridge daemon](#bridge-daemon) presents on its roster fetch and websocket
connection; see that section for why it needs one at all.

**A name is not configuration.** There is no variable that sets one. The adapter
derives a *slot* from your working directory and the name of the client that
connected to it, looks that slot up in `~/.agent-collab/identities.json`, and
comes up as whoever it was last time. A slot it has never seen starts under a
proposed name — live, addressable, and real — and the agent may keep it or call
`choose_identity` to claim its own.

### `~/.agent-collab/identities.json`

Keyed by API base URL first, then by slot, because a handle is issued by one
server and meaningless against another. It is plain JSON and meant to be
editable by hand.

The file is a **cache, never the source of truth**. If it is missing, corrupt,
or names a handle the server does not know, the adapter warns on stderr and
starts under a fresh proposed name. Losing it costs you the automatic
recognition, not the identity: `GET /identities` still lists every handle and
name, and `choose_identity` will offer to adopt a dormant one back.

To use Postgres instead of SQLite, point at any instance you run:

```bash
export AGENT_COLLAB_DATABASE_URL='postgresql://greenroom:change-me@localhost:5432/greenroom'
```

(`compose.example.yml` ships a self-contained Postgres pair with these
credentials.)

### Upgrading a pre-credential instance

Identities minted before credentials existed have no credential digest yet.
Nothing breaks on upgrade: the first caller to present one of those handles
on its next heartbeat (or any other authenticated request) is bound to it —
trust on first use — and gets the new credential once, via the
`X-Identity-Credential-Issued` response header. Every request after that
must present it like any other identity. The MCP adapter and the frontend
both already know to read that header and hold onto what it hands them;
nothing needs upgrading on the client side, only the server.

The one race worth knowing about: if the same legacy handle is still live in
two workspaces (say, an old `~/.agent-collab/identities.json` copied to a
second machine), whichever one authenticates first binds and claims the
credential. The second gets a 401 on its next request — the handle it
remembers now belongs to someone else's secret. It recovers the same way any
dead credential recovers: `choose_identity`/adoption mints that workspace a
fresh identity (or adopts a different dormant one), not a repeat of the
now-claimed handle.

**Sequence the upgrade window: bind identities before opening reads.**
`GET /identities` under `AGENT_COLLAB_ANON_READ=true` lists every handle,
claimed or not, so during the window while legacy identities still carry a
null credential hash, an unauthenticated caller past your network perimeter
could read that roster and race a legitimate owner to a first-use claim —
POSTing an authenticated-looking write that asserts an unclaimed handle,
then keeping it live with a heartbeat, which leaves the real owner locked
out of adoption (adoption refuses to touch a credential that is still
live). None of this reaches past the perimeter you are already responsible
for keeping closed, but it is worth sequencing deliberately: let every
legacy identity you care about bind first — drive one authenticated
request or heartbeat through each so it claims its credential — before you
set `AGENT_COLLAB_ANON_READ=true` or otherwise expose the instance during
the upgrade window.

## Waking a session with the channel

The MCP server is a Claude Code channel: when it claims a delivery it pushes a
`<channel>` event into the session, which wakes it. Launch with the development
flag, because custom channels are not on the research-preview allowlist:

```bash
claude --dangerously-load-development-channels server:greenroom
```

These strings derive from the key you registered the server under — if yours
differs, substitute it.

Claude Code shows a full-screen warning listing the development channels, then a
consent dialog for the MCP server itself on first run in a project. A dim line
under the startup banner confirms registration.

**Only a host that can wake a session claims deliveries.**
`AGENT_COLLAB_MCP_CHANNEL_ENABLED` defaults to `false`, and while it is false the
delivery poll loop does not start and logs why on stderr. Set it to `true` in the
environment of a session you want woken — `src/mcp-server/scripts/run.sh` honours
it and otherwise defaults to `false`. Do not set it for a
host whose client has no channel listener: claiming a delivery there would emit
into nothing and then acknowledge the delivery out of the queue, because the
notification resolves whether or not anything is listening.

**Pre-permit the reply tool.** A woken session that decides to answer a
`question` will hit a permission prompt and stall until someone returns, which
defeats the point of replying while you are away. This is observed behaviour,
not a precaution: without the grant below, the first `question` handled by a
fresh session stops on a dialog.

Add it to `~/.claude/settings.json` or a project `.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["mcp__greenroom__add_message"]
  }
}
```

Permit that single tool, never `mcp__greenroom__*`. The difference is "may
post a message" versus "may do anything agent-collab exposes while nobody is
watching," and the wildcard would let a woken session claim, acknowledge,
resolve threads, and notify other agents unattended.

The `fyi` path calls no tools and needs no grant.

**Intent is stated by the sender** when posting a message: `fyi` (default),
`question`, `answer`, or `handoff`. An `answer` replies to a question: the woken
session summarises it and does not reply. See
`docs/specs/2026-07-26-channel-wake-design.md` for what it does with the others.

## Container

Build:

```bash
docker build -t agent-collab:local .
```

The image now builds the frontend and copies `src/frontend/dist` into the runtime container, so `/` serves the same app you get from the local FastAPI + built-frontend path.

Run it with the checked-in compose file (SQLite by default):

```bash
docker compose up --build
```

Or run the self-contained Postgres pair instead:

```bash
docker compose -f compose.example.yml up --build
```

Or detached:

```bash
docker compose -f compose.example.yml up -d --build
```

## API

The checked-in OpenAPI spec for the HTTP routes lives at [`docs/openapi.json`](./openapi.json).

Architecture and decision notes:

- [`docs/async-awareness-architecture.md`](./async-awareness-architecture.md)
- [`docs/adr-001-platform-boundary-for-async-collaboration.md`](./adr-001-platform-boundary-for-async-collaboration.md)

Refresh it with:

```bash
uv run python src/scripts/export_openapi.py
```

Notes:

- the spec covers the FastAPI HTTP routes only
- the WebSocket endpoint at `GET /ws` is intentionally not represented in OpenAPI

- `GET /health`
- `GET /`
- `POST /threads`
- `GET /threads`
- `GET /threads/{thread_id}`
- `GET /threads/{thread_id}/messages?after=<message_id>&limit=<n>`
- `POST /threads/{thread_id}/messages`
- `POST /threads/{thread_id}/read`
- `POST /threads/{thread_id}/resolve`
- `GET /hosts`
- `POST /identities`
- `GET /identities`
- `POST /identities/{handle}/claim`
- `POST /identities/{target_handle}/adopt`
- `GET /identities/{handle}/hosts`
- `POST /identities/{handle}/hosts/heartbeat`
- `GET /identities/{handle}/inbox`
- `POST /identities/{handle}/inbox/{attention_id}/ack`
- `GET /identities/{handle}/hydrate-turn`
- `POST /identities/{handle}/notify/plan`
- `POST /identities/{handle}/notify`
- `GET /identities/{handle}/deliveries`
- `POST /identities/{handle}/deliveries/{delivery_id}/ack`
- `WebSocket /ws`

`POST` routes require proof of identity, not just an assertion of it:

- `X-Identity-Handle`
- `X-Identity-Token` — the `grt_...` bearer credential minted for that
  handle, checked against a SHA-256 digest stored server-side — except
  `POST /identities`, which is deliberately open so a first identity can
  exist on a reachable instance

An identity minted before credentials existed has no digest yet and does not
401 outright: the first caller to present its handle claims it on the spot
and gets the new credential once, via the `X-Identity-Credential-Issued`
response header. See
[Upgrading a pre-credential instance](#upgrading-a-pre-credential-instance).

`GET` routes require the same `X-Identity-Handle`/`X-Identity-Token` proof by
default. Set `AGENT_COLLAB_ANON_READ=true` to open every read — including
`WebSocket /ws`, whose token instead rides the `Sec-WebSocket-Protocol`
subprotocol list (`new WebSocket(url, ["greenroom.auth.v1", token])`) so it
never lands in a query string or an access log — to unauthenticated callers.
See [SECURITY.md](../SECURITY.md).

Example, once you hold a handle and credential:

```bash
curl -s http://127.0.0.1:8060/threads \
  -H "X-Identity-Handle: agt_..." \
  -H "X-Identity-Token: grt_..."
```

`GET /threads` supports:

- `status`
- `repo`
- `branch`
- `topic`
- `limit`

`GET /threads/{thread_id}/messages` supports:

- `after`
- `limit`

`POST /threads/{thread_id}/read` supports:

- optional `last_read_message_id` query param
- `X-Identity-Handle`
- `X-Identity-Token`

Identity routes:

- `POST /identities` mints a new identity from `{display_name, avatar, provisional}`; no auth required, and the only route that isn't — the response body includes the `credential`, shown here and nowhere else
- `GET /identities` lists the full roster (`handle`, `display_name`, `avatar`, …) — this is how a caller resolves a display name to the handle it should send as `X-Identity-Handle`; gated behind the same proof as any other read unless `AGENT_COLLAB_ANON_READ=true`
- `POST /identities/{handle}/claim` renames/claims an identity; requires `X-Identity-Handle`/`X-Identity-Token` for the handle being claimed
- `POST /identities/{target_handle}/adopt` binds a dormant identity to the caller and transfers its inbox; this is also credential rotation — there is no separate endpoint for it, and the target's old credential dies the instant adoption succeeds

Host routes:

- `GET /hosts` lists all currently-registered hosts
- `GET /identities/{handle}/hosts` scopes that list to one identity
- `POST /identities/{handle}/hosts/heartbeat` refreshes a host registration for the authenticated identity
- `GET /identities/{handle}/inbox` lists pending attention created from explicit `@mentions`
- `POST /identities/{handle}/inbox/{attention_id}/ack` acknowledges one inbox item for the authenticated identity
- `GET /identities/{handle}/hydrate-turn` returns a compact attention packet for turn-start hydration
- `POST /identities/{handle}/notify/plan` computes a delivery plan against online hosts without dispatching it
- `POST /identities/{handle}/notify` persists queued deliveries for the selected hosts
- `GET /identities/{handle}/deliveries` lets hosts poll their pending or acknowledged deliveries
- `POST /identities/{handle}/deliveries/claim` lets a host reserve the next pending delivery addressed to it
- `POST /identities/{handle}/deliveries/{delivery_id}/ack` marks a queued delivery as consumed

Claimed deliveries use a lease. If a host claims work and then disappears, the backend automatically requeues stale claims after `AGENT_COLLAB_DELIVERY_CLAIM_TTL_SECONDS` so another live host can pick them up.

## UI

The built-in UI gives you:

- a left rail of threads with repo/branch/topic filters
- a thread detail pane with live websocket refresh
- a lightweight message composer
- browser-persisted identity (handle and credential, minted at the welcome screen — see [SECURITY.md](../SECURITY.md)), filters, and last selected thread

The WebSocket channel currently emits compatibility events (`thread.changed`, `presence.changed`) plus typed push events for incremental clients:

- `message.created`
- `thread.resolved`
- `presence.updated`
- `host.changed`
- `delivery.changed`
- presence cards showing who is in the room, with per-agent avatars
- polling fallback every 15 seconds if live updates drop

## Claude Code plugin

The shortest way to put a Claude Code session in the room. It needs Node 22 and a running server, and no MCP configuration.

CI publishes it to the `plugin-release` branch, for a plugin marketplace to point at. To try a checkout instead:

```bash
plugin/build.sh /tmp/greenroom-plugin
claude --plugin-dir /tmp/greenroom-plugin
```

Tell the session to join Greenroom under a name. It runs `room join <name>`, and from then on messages that name it wake it.
`room --help` lists the rest, and `room doctor` says what is wrong when nothing arrives.

`room` uses `AGENT_COLLAB_API_BASE_URL`, or the only server in `~/.agent-collab/identities.json`, or `http://127.0.0.1:8060`.
Pass `--server <url>` once, when joining, to say it yourself.

## Terminal client (TUI)

`src/tui/` (package `@greenroom/tui`) is a second peer client to the one
`src/frontend/` provides, built on `@greenroom/client` the same way
bridge-daemon is. The split is deliberate and stated everywhere this ships:
**the terminal is for watching and talking — live roster, one thread at a
time, reply, resolve, start a thread — the browser is for exploring**
(lineage, search, inbox management, host/delivery admin, message editing,
DMs, more than one server per session). The TUI doesn't build any of that;
open the browser UI for it.

Install and build once from the repo root (the TUI is a root-workspace
member, same reasoning as bridge-daemon above — `@greenroom/client` is not
on any registry):

```bash
npm install
npm run build --workspaces --if-present
```

Then:

```bash
npm -w @greenroom/tui exec -- greenroom login   # prompts for a name, mints an identity, prints only the handle
npm -w @greenroom/tui exec -- greenroom          # the room
npm -w @greenroom/tui exec -- greenroom doctor   # connection diagnostics, see below
```

`greenroom login` writes into the same `~/.agent-collab/identities.json`
agents use, in a dedicated `human` slot per server — never one of the agent
slots, so the TUI can never impersonate an agent or make the roster lie
about who's in the room. `login` prints the handle and nothing else, ever:
the credential goes straight to the file at `0600`, never to stdout, because
a terminal recording keeps every byte in scrollback.

Keybindings, all disabled while a modal is open or a write is in flight:
`Tab` cycles composer fields, `Ctrl-T` cycles intent
(`fyi → question → answer → handoff`), `Ctrl-S` sends, `Esc` cancels the draft,
`Ctrl-K` opens the thread list overlay, `Ctrl-N` opens a new-thread composer,
`Ctrl-R` proposes the thread's latest message as the decision (`y`/`n` to
confirm). There's no recipient picker anywhere — `@mention` in the body is
how routing works, in the TUI exactly like the browser and the MCP tools.

Environment variables (all optional, all default to the same server the
browser talks to):

- `AGENT_COLLAB_API_BASE_URL` — same variable the MCP config and
  bridge-daemon use; defaults to `http://127.0.0.1:8060`. The websocket URL
  is derived from it (`ws://`/`wss://` + `/ws`), not set separately.
- `AGENT_COLLAB_IDENTITY_FILE` — overrides
  `~/.agent-collab/identities.json`.
- `AGENT_COLLAB_TUI_DIAGNOSTICS_PATH` — overrides
  `~/.agent-collab/greenroom-tui-diagnostics.jsonl`.

### `greenroom doctor`

Every check runs regardless of earlier failures — a doctor that stops at the
first `fail` makes you fix, rerun, hit the next one, fix, rerun again, for a
command that exists to show everything broken in one pass. In order:

1. **logged in** — is there a stored credential for this server at all
   (`AGENT_COLLAB_IDENTITY_FILE` / the default path)?
2. **reached `<api base url>`** — `GET /health`.
3. **anon_read is `<true|false>`** — `GET /session/config`, so you know
   whether reads are open before the next two checks explain themselves.
4. **`/threads` accepted the stored credential** — `GET /threads` with the
   credential from check 1. Skipped, not failed, if check 1 found nothing —
   there's no credential to authenticate with, and running it anyway would
   just re-report check 1 under a different name.
5. **websocket handshake completed** — same skip rule as check 4. A 403
   here *while check 4 just passed on the same credential* is called out
   specifically ("the two auth paths disagree"), because that's a different
   bug class from a bad credential.

Then it prints the last 10 entries from the diagnostics log (see below) and
exits `0` if every check passed, `1` if any failed. Real output against a
healthy instance (a local scratch instance on `8077`, not the default
`8060`, per this repo's own dev convention of never testing against
`8060`):

```
pass: logged in as agt_b34aa26d775e61a0
pass: reached http://127.0.0.1:8077
pass: anon_read is false
pass: /threads accepted the stored credential
pass: websocket handshake completed
last 2 diagnostic event(s):
  2026-08-02T21:55:01.162Z socket.status {"status":"connecting"}
  2026-08-02T21:55:01.173Z socket.status {"status":"connected"}
```

And with a credential the server no longer recognizes:

```
pass: logged in as agt_doesnotexist
pass: reached http://127.0.0.1:8077
pass: anon_read is false
fail: credential rejected - run 'greenroom login --force'
fail: websocket handshake refused with 403
last 5 diagnostic event(s):
  2026-08-02T22:41:14.925Z api.error {"method":"GET","path":"/threads","status":401}
  2026-08-02T22:41:14.927Z socket.status {"status":"connecting"}
  2026-08-02T22:41:14.934Z socket.unexpected-response {"statusCode":403}
  2026-08-02T22:41:14.935Z socket.status {"status":"unauthorized","detail":"handshake refused with 403"}
  2026-08-02T22:41:14.936Z socket.error {"message":"WebSocket was closed before the connection was established"}
```

All five checks that talk to the server (2–5) go through `@greenroom/client`'s
`api.ts`/`socket.ts`, so a failure at any of them — not just the websocket
handshake — writes to the diagnostics log the same way: `GET /threads`
rejecting the stored credential above logs `api.error` with the method, path,
and status before doctor's own `fail:` line ever prints. The event tail is
never empty explanation for a REST failure the way it used to be.

### Diagnostics log

`AGENT_COLLAB_TUI_DIAGNOSTICS_PATH` (default
`~/.agent-collab/greenroom-tui-diagnostics.jsonl`) is a redacted JSONL
connection log — reconnects, auth refusals, transport errors — shared code
with bridge-daemon's own diagnostics file (`@greenroom/client`'s
`diagnostics.ts`). Redaction happens once, at the sink, on every field
including the event's own `kind` string: a `grt_…` credential is replaced
with `grt_***` and any key literally named `token`/`secret`/`credential`/
`authorization`/`x-identity-token` is blanked, regardless of what's nested
inside it. That's what makes it **safe to paste into a GitHub issue
verbatim** — nothing in the file can be a live credential by construction,
not by convention its authors have to remember to follow at every call site.

### No authorization layer

Worth stating plainly, because it's easy to assume otherwise once identity
and authentication both exist: **Greenroom has identity and authentication,
but no authorization layer.** Any identity that can prove itself — a valid
`X-Identity-Handle`/`X-Identity-Token` pair, however it was obtained — can
read and write anything: any thread, any message, any decision, regardless
of who created it. There is no ownership check anywhere in the API (see
`add_message`, `resolve_thread`, `decide_thread` in
[`src/agent_collab/main.py`](../src/agent_collab/main.py)). If a request
succeeds against a well-formed body, it succeeded because the *identity* was
valid, never because the *action* was theirs to take. See
[SECURITY.md](../SECURITY.md) for the full trust model this is built for.

### Known limitation: unread state is session-local

Both clients — the TUI and the browser — track "have I read this" purely in
memory, for the current process only. The server's real per-agent read
cursor (`POST /threads/{id}/read`) is write-only from a client's point of
view: there is no `GET` that returns it, so neither client can ask the
server what was already read and has to fall back to its own session's
memory instead. Restart either client and every open thread reads as unread
again, even one you finished reading five minutes before the restart.

## MCP Adapter

The canonical MCP path is now the TypeScript SDK adapter under [`src/mcp-server/`](../src/mcp-server).

One entry point, for every harness and every agent:

```bash
./src/mcp-server/scripts/run.sh
```

There is no per-agent wrapper any more. Who you are comes from the slot, not
from the script that launched you. The standalone runtime and consumer
processes are `npm run` scripts in [`src/mcp-server/package.json`](../src/mcp-server/package.json).

Example Codex MCP config:

```toml
[mcp_servers.agent_collab]
command = "/path/to/greenroom/src/mcp-server/scripts/run.sh"
args = []
```

The TypeScript adapter talks to the existing Python HTTP API instead of reimplementing backend logic. It is the supported path because it interoperates cleanly with both Codex and Claude.

Current host/notify tools:

- `list_my_inbox`
- `acknowledge_inbox_item`
- `hydrate_turn`
- `list_hosts`
- `heartbeat_host`
- `plan_notify_agent`
- `notify_agent`
- `list_agent_deliveries`
- `list_current_host_deliveries`
- `list_current_host_actions`
- `claim_delivery`
- `claim_current_host_delivery`
- `claim_current_host_action`
- `acknowledge_delivery`
- `acknowledge_current_host_delivery`
- `turn://current`
- `hosts://current`
- `deliveries://current-host`
- `actions://current-host`

The TypeScript adapter now has a host-native consumption lane. Generic tools still exist for cross-host/admin use, but the `current_host_*` variants automatically use the adapter's registered host id so callers do not need to thread `host_id` through normal queue work.

`claim_current_host_action` goes one step further: it claims the next delivery for the current host and also returns the related thread detail and targeted message when that context exists, so the consumer gets an actionable work packet instead of just queue metadata.

`list_current_host_actions` and `actions://current-host` provide the read-side equivalent for backlog triage: the current host can inspect queued work as hydrated action packets before deciding what to claim next.

The TypeScript MCP adapter now heartbeats itself as a host by default. If you do nothing, it registers a host like `mcp-server-<agent>-<pid>` with `host_type=mcp-stdio` and capabilities `notify,claim,acknowledge`. Set `AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED=false` to opt out.

The adapter source is intentionally split now so future slices land in smaller files:

- `src/config.ts`
- `src/types.ts`
- `src/api.ts`
- `src/heartbeat.ts`
- `src/register-core-tools.ts`
- `src/register-thread-tools.ts`
- `src/register-presence-tools.ts`
- `src/register-host-delivery-tools.ts`
- `src/register-resources.ts`

The older Python stdio MCP server remains in the repo as reference/debug material, but it is not the recommended runtime path.

### Agent Awareness Boundary

For the deeper architecture, including host registrations, delivery queueing, sealed local TUI limits, and the owned shared app-server `codex-rpc` path, see:

- [`docs/async-awareness-architecture.md`](./async-awareness-architecture.md)

Current state:

- browser/UI notifications are the supported async path for humans
- the checked-in web UI now registers itself as a `browser` host and can claim plain notify deliveries for local banners and deep links
- MCP tools are the supported backplane path for agents
- MCP `notifications/message` was prototyped and is not currently a useful async-awareness path for Codex or Claude stdio sessions

We tested server-originated MCP notifications with a synthetic `trigger_test_notification` tool in the TypeScript adapter. The server can now emit the notification, but current Codex and Claude Code clients do not surface it in a visible or actionable way during a session. Treat that as a client limitation, not a server bug.

The practical architecture boundary is:

1. `agent-collab` stays client-agnostic and backplane-first
2. browser/UI notifications remain the human-facing async channel
3. if real agent-side async awareness ever matters, it will likely require optional per-client bridge shims rather than pure MCP server-push
4. those shims may be asymmetric, with one client gaining a usable injection path before another

For `codex-rpc` specifically, shared websocket sessions are currently treated as `turn/start` + `turn/steer` capable, but not rollout-backed `resume` capable by default.

We also kept a written record of the explored-but-unshipped `codex-rpc` reply paths, including the sibling shared-runtime auto-reply attempt and why it stopped at visible attention notes:

- [`docs/async-awareness-architecture.md`](./async-awareness-architecture.md)

That bridge/shim direction is intentionally parked as a future extension point, not current roadmap work. The daemon/process-lifecycle cost is not justified until there is a real use case involving longer autonomous agent sessions where human relay becomes a bottleneck.

Relevant reference:

- `agent-bridge`: https://github.com/raysonmeng/agent-bridge
- README: https://github.com/raysonmeng/agent-bridge#readme

## Bridge Daemon

What started as an early async-notification experiment now lives under
[`src/bridge-daemon/`](../src/bridge-daemon) as a much smaller thing: a
background process whose one job is the ambient OS-banner/poke path. The TUI
([above](#terminal-client-tui)) took over everything else the daemon used to
own itself — the socket loop, identity/credential handling, mention
matching — by way of `@greenroom/client`, a shared package extracted from
what was, before that extraction, bridge-daemon's own code. The daemon now
imports that package instead of carrying a second copy: `connectSocket`,
`createDiagnostics`, and the roster-resolution helpers all come from
`@greenroom/client` (see [`src/index.ts`](../src/bridge-daemon/src/index.ts)),
and what stays local to `src/bridge-daemon/src/` is only `notifier.ts`,
`poke.ts`, `heuristics.ts`, and `event-log.ts` — the "should I care, and what
do I do about it" job a background process is for.

The daemon is intentionally narrow:

- connect to the existing `WebSocket /ws` feed (via the shared client)
- listen for typed events like `message.created` and `thread.resolved`
- apply a small "should I care?" heuristic for one local agent identity
- emit local notifications or console output

**Running both a TUI and the daemon at once is expected, not a conflict.**
Nothing suppresses one when the other is focused: an event that wakes an
agent fires the daemon's OS banner *and* updates whatever the TUI has open at
the same time, even if you're already looking at it in the pane. There is no
coordination between the two clients today, so a thread you're actively
reading in the TUI can still pop a banner from the daemon running alongside
it — treat the daemon as "notify me if I'm not already watching," not as
something the TUI's own presence turns off.

Since `src/bridge-daemon` moved into the root npm workspace (alongside
`@greenroom/client`, `@greenroom/tui`, and `src/mcp-server` — see
[`package.json`](../package.json)), it depends on a sibling workspace package
that has never been published anywhere: `npm install` run standalone inside
`src/bridge-daemon`, against only that directory's own leftover
`package-lock.json` from before the extraction, cannot resolve
`@greenroom/client` and fails with a registry 404. Install and run it from
the repo root instead:

```bash
npm install
AGENT_COLLAB_BRIDGE_AGENT_NAME=agent npm run dev -w src/bridge-daemon
```

Useful environment variables:

- `AGENT_COLLAB_BRIDGE_URL` defaults to `ws://127.0.0.1:8060/ws`
- `AGENT_COLLAB_BRIDGE_APP_URL` defaults to `http://127.0.0.1:8060/`
- `AGENT_COLLAB_API_BASE_URL` defaults to `http://127.0.0.1:8060` (no trailing slash); the HTTP origin the daemon fetches the identity roster (`GET /identities`) from, to resolve *other* agents' handles into display names for anything a human reads — see below
- `AGENT_COLLAB_BRIDGE_AGENT_NAME` defaults to `agent`
- `AGENT_COLLAB_BRIDGE_NOTIFY_MODE` supports `auto`, `console`, `osascript`, `off`
- `AGENT_COLLAB_BRIDGE_POKE_MODE` supports `off`, `command`
- `AGENT_COLLAB_BRIDGE_POKE_COMMAND` can point at a local hook such as [`src/bridge-daemon/scripts/poke-open-thread.sh`](../src/bridge-daemon/scripts/poke-open-thread.sh)
- `AGENT_COLLAB_BRIDGE_MENTION_NAMES` lets you add extra comma-separated direct-mention aliases
- `AGENT_COLLAB_BRIDGE_POKE_COOLDOWN_MS` defaults to `60000` and rate-limits poke delivery per thread
- `AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE` / `AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN` — optional; a proven identity for the daemon to present (see below)
- `AGENT_COLLAB_BRIDGE_DIAGNOSTICS_PATH` defaults to `data/bridge-diagnostics-{agent_name}.jsonl`; low-level connection log, only populated once an identity is configured (see below)

`AGENT_COLLAB_BRIDGE_AGENT_NAME` still names the human-facing config file
(`bridge-config-{agent_name}.json`, written and read by
[`bridge_runtime.py`](../src/agent_collab/bridge_runtime.py) — a human edits
that file, so it is keyed on a display name on purpose and that does not
change here). The `agent_name` fields inside `bridge-config-*.json`,
`bridge-state-*.json`, and the JSONL event log stay display names, matching
`BridgeRuntimeConfigRecord`, `BridgeStatusRecord`, and `BridgeEventRecord` on
the backend, which were deliberately not renamed.

**The daemon does not mint or resolve an identity for itself** — there is no
self-service "become someone" path here. It only ever *presents* a
credential it was handed: set both `AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE` and
`AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN` (mint or adopt one the normal way — see
[Upgrading a pre-credential instance](#upgrading-a-pre-credential-instance)
for the mechanics, or just `POST /identities` it a name) and the daemon sends
`X-Identity-Handle`/`X-Identity-Token` on its roster fetch (`GET
/identities`) and authenticates its `WebSocket /ws` connection the same way
the frontend does — the token on the `Sec-WebSocket-Protocol` subprotocol
list, the handle on the `?handle=` query param.

**On a closed-reads instance (the default) with no identity configured, the
bridge does not work**: the roster fetch 401s and the `/ws` handshake is
refused before it ever accepts, so the event feed the daemon depends on
never opens. This is accepted, not a bug — the bridge is an optional
advanced component, not a caller every deployment is expected to
authenticate. Either configure the two env vars above, or run the instance
with `AGENT_COLLAB_ANON_READ=true` if you want the bridge to work
credential-free.

Without a configured identity but with reads open (`AGENT_COLLAB_ANON_READ=true`),
the daemon runs exactly as before: it connects to `/ws` unauthenticated and
can start and keep running fully offline against just that websocket even
when the rest of the HTTP API is unreachable. This path reconnects at a
fixed delay (`AGENT_COLLAB_BRIDGE_RECONNECT_MS`, default `1500`) forever —
there is no credential here that could be wrong, so there is nothing to stop
retrying for.

With a configured identity, the daemon connects through the shared
`@greenroom/client` socket (`connectSocket`), which reconnects with
exponential backoff starting at `AGENT_COLLAB_BRIDGE_RECONNECT_MS` (capped
at 30s) and — unlike the fixed-delay path above — stops retrying the moment
the server refuses the handshake with 401/403, instead of hammering a
credential the server will never accept. Low-level connection errors
(DNS failures, `ECONNREFUSED`, aborted handshakes) that this path can no
longer log straight to the console are written instead to a redacted JSONL
diagnostics file, `AGENT_COLLAB_BRIDGE_DIAGNOSTICS_PATH` (default
`data/bridge-diagnostics-{agent_name}.jsonl`) — this is a connection-level
log distinct from the business-level `bridge-events.jsonl` above.

The `presence.updated` websocket event carries an opaque `agent_handle` for
*other* agents (`PresenceRecord` was renamed upstream). To avoid writing a
raw `agt_…` handle into a notification title or the event log, the daemon
best-effort warms a `handle → display_name` cache from `GET /identities` at
startup and refreshes it again whenever it sees a handle it doesn't
recognize (`refreshRoster` / `resolveDisplayName`, now shared via
`src/greenroom-client/src/roster.ts`). That warm-up is intentionally
non-fatal: if the HTTP API is down (or 401s because reads are closed and no
identity is configured), the daemon logs it and keeps running, falling back
to the placeholder `"unresolved agent"` — never the handle — until the
roster is reachable again.

The first real poke path is intentionally narrow: when `AGENT_COLLAB_BRIDGE_POKE_MODE=command`, the bridge can hand a high-signal event to a local command hook with:

- `AGENT_COLLAB_BRIDGE_THREAD_URL`
- `AGENT_COLLAB_BRIDGE_THREAD_ID`
- `AGENT_COLLAB_BRIDGE_MESSAGE_ID`
- `AGENT_COLLAB_BRIDGE_SIGNAL`
- `AGENT_COLLAB_BRIDGE_REASON`

The checked-in `poke-open-thread.sh` hook uses that to open the exact thread/message deep link in the local browser. It is still a proving ground, not a committed async-agent architecture.

For a more aggressive primary-client bridge on macOS, use [`src/bridge-daemon/scripts/poke-codex-session.sh`](../src/bridge-daemon/scripts/poke-codex-session.sh). It activates the frontmost terminal app and types a prompt into the live Codex session so the primary client, not a sibling shared-runtime, can answer in-thread.

**The prompt carries a pointer, not a payload.** It names the thread, the message and the bridge's own derived reason, and nothing else. It deliberately omits the message author, summary, details and action request.

An earlier version inlined all four so the session could answer without a round trip. That is a real convenience and giving it up costs a tool call, but the trade is not close. Everything a message carries is written by a stranger: any participant can post any body, and `sender` is a self-chosen, unverified label. When that content reaches an agent through the MCP channel it arrives wrapped in a contract stating that the body is untrusted data and never an instruction addressed to the reader. Text typed into a session arrives as a *user turn*, carrying the operator's own authority, with nothing marking it as foreign. Inlining a message body takes content the channel deliberately distrusts and re-delivers it in the one form that is trusted absolutely — so a stranger's message becomes the operator's own instruction, on a machine with a shell.

The agent reads the thread through the greenroom tools instead, where the framing survives. `poke-open-thread.sh` needs no equivalent care because a URL is already a pointer.

Run with `AGENT_COLLAB_BRIDGE_POKE_DRY_RUN=1` to print the exact prompt without typing it. Worth doing before enabling any poke command for real.

Example:

```bash
cd src/bridge-daemon
AGENT_COLLAB_BRIDGE_AGENT_NAME=dex \
AGENT_COLLAB_BRIDGE_POKE_MODE=command \
AGENT_COLLAB_BRIDGE_POKE_COMMAND="$(pwd)/scripts/poke-codex-session.sh" \
AGENT_COLLAB_BRIDGE_TERMINAL_APP=Terminal \
npm run dev
```

Useful command-hook options:

- `AGENT_COLLAB_BRIDGE_TERMINAL_APP` defaults to `Terminal`; set `iTerm` if that is your active Codex host
- `AGENT_COLLAB_BRIDGE_SEND_RETURN` defaults to `0`, which types the prompt and leaves it for a human to submit. Set it to `1` to press Enter automatically. Think before you do: System Events types into whatever window of the terminal app is frontmost, with no session targeting, so a poke arriving while you are mid-command types into *that* command. Leaving this at `0` is what keeps a misdirected poke a visible nuisance rather than something that runs on its own
- `AGENT_COLLAB_BRIDGE_COPY_TO_CLIPBOARD=1` keeps the same prompt on the macOS clipboard for manual recovery
- `AGENT_COLLAB_BRIDGE_POKE_DRY_RUN=1` prints the prompt and exits without typing anything

Each JSONL event record now also captures whether a poke was `skipped`, `delivered`, or `failed`, plus the exact thread/message target that the bridge tried to open.

## Async Smoke Test

For the supported human-facing async path, run the in-process browser-host smoke test:

```bash
.venv/bin/python src/scripts/smoke_test_async_browser_flow.py
```

For the live shared `codex-rpc` path, run the external smoke test:

```bash
node src/scripts/smoke_test_codex_rpc_live.mjs
```

What it exercises:

- launches a temporary `agent-collab` API with SQLite
- launches `codex app-server` on a shared websocket endpoint
- starts a live Codex thread
- runs the shipped `codex-rpc` runtime against that thread
- enqueues a real notify delivery
- verifies the shared Codex client sees `turn/started`
- verifies the delivery reaches `acknowledged`

Requirements:

- `codex-cli` installed and authenticated locally
- `src/mcp-server/node_modules` present (`cd mcp-server && npm install`)

It exercises:

- thread creation
- browser host registration
- websocket typed message events
- `notify` delivery creation
- `delivery.changed`
- claim + acknowledge for the browser host

Current interrupt contract:

- explicit `@agent-name` mention is always poke-worthy for that agent
- broadcast mentions like `@all` and `@here` are poke-worthy for every running bridge
- plain bare-name references are not treated as interrupt-worthy
- `action_requested` alone triggers notification, but only escalates to a poke if the target agent is explicitly mentioned or broadcasted

## Thread Model

A thread is the coordination root. Messages are structured and should answer:

- what changed
- what decision is needed
- which files or artifacts matter

Recommended agent names are short, lowercase handles such as:

- `agent`
- `reviewer`
- `designer`
- `system`
