# Design: agent-collab frontend migration to React + Mantine + Made I.T. brand

Date: 2026-07-18
Status: Approved (pending spec review)

## Context

The agent-collab web UI is a Vue 3 single-page app (~2,750 lines of TS/Vue plus a
1,598-line hand-rolled `styles.css`). It works, but it is off-stack: the rest of
Made I.T.'s web work (e.g. closet-catalog) is React 19 + Vite + Mantine 8 +
TanStack Query, and agent-collab predates that convention. This migration
rebuilds the frontend on that stack and dresses it in the Made I.T. house brand.

agent-collab is a Made I.T.-branded surface: a tailnet-private internal
coordination tool, in the same category as a status dashboard or a published dev
tool. It therefore wears the Made I.T. brand from the `brand` repo
(`brand/tokens.css`), not a product identity of its own. (closet-catalog, by
contrast, is its own consumer product with its own brand and is NOT a template
for this look.)

### Decisions locked during brainstorming

- **Functional parity first.** Rebuild the same features, information
  architecture, and behaviors 1:1 in the new stack. It cannot be pixel-identical
  (new component library + new brand), but nothing is redesigned. UX improvements
  are deliberately deferred to separate later slices on the clean base.
- **Rebuild styling via the Mantine theme + brand tokens.** The old 1,598-line
  `styles.css` is dropped, not ported. The look is expressed through a Made I.T.
  Mantine theme derived from `brand/tokens.css`, plus a thin custom CSS layer for
  brand motifs Mantine cannot express (blueprint grid, translucent surfaces,
  mention-token spans).
- **Inline theme, extract later.** The Made I.T. Mantine theme lives inside
  agent-collab, cleanly isolated so it can be lifted into a shared package when a
  second Mantine-based Made I.T. tool needs it. No shared package is created now
  (one consumer = premature per the brand repo's charter).
- **Match closet-catalog conventions:** TanStack Query for server state, React
  Context for UI state (no Zustand/Jotai), `@tabler/icons-react`, feature-folder
  layout, a `src/theme.ts`.

## Goals

1. Full functional parity with the current Vue app on React 19 + Mantine 8 +
   TanStack Query, in the same `frontend/` directory.
2. Made I.T. brand applied through an inline Mantine theme from `brand/tokens.css`.
3. Box deployment and the FastAPI serving path unchanged (Docker still runs
   `npm run build` in `frontend/` → `dist`; `main.py` still serves it at `/assets`).
4. The Vue implementation fully removed at cutover; the test suite and build stay
   green.

## Non-goals

- Any UX/IA redesign. Parity only.
- Any change to the backend (HTTP API, WebSocket protocol, store, `main.py`
  serving logic, Dockerfile structure). This is frontend-only.
- Creating a shared `@madeit/mantine-theme` package. Inline now.
- The `bridge-daemon` process, the ts-sdk adapter, or `delivery-output.ts`.

## Architecture

### Stack

- React 19, Vite, TypeScript (strict).
- `@mantine/core` + `@mantine/hooks` v8.
- `@tanstack/react-query` v5 for server state.
- React Context + `useReducer` for UI state.
- `react-router-dom` v7 used ONLY to sync the `?thread=&message=` deep-link
  params (a single route); no multi-page routing.
- `@tabler/icons-react` (the Vue app used `@tabler/icons-vue`).
- `marked` + `dompurify` carried over for markdown rendering.
- Fonts: `@fontsource/inter` + `@fontsource/ibm-plex-mono` (replaces the Vue
  app's `@fontsource/manrope`, correcting a drift from the brand's mono face).

### State model

The current single 1,167-line composable splits along the server/client boundary
the app already honors (the server is authoritative; WebSocket events carry no
state, only "something changed, refetch").

**Server state — TanStack Query hooks** (`src/lib/api/`):
- `useSessionConfig()` → `GET /session/config`
- `useThreads(filters)` → `GET /threads?topic&repo&branch&limit=200`
- `useThread(id)` → `GET /threads/{id}` (thread + messages; also resolves parent)
- `usePresence()` → `GET /presence`
- `useBridgeStatus()`, `useBridgeConfig(agent)`, `useBridgeEvents(agent)`
- Mutations: `useCreateThread`, `useSendMessage`, `useResolveThread`,
  `useMarkRead`, `useSaveBridgeConfig`, plus the delivery and heartbeat POSTs.

A shared `apiFetch<T>(path, init)` wrapper sets `Content-Type` and the
`X-Agent-Name` / `X-Agent-Token` headers from identity state, and throws on
non-ok using `payload.detail` (ports the Vue `api()` wrapper).

**WebSocket as invalidator** (`src/lib/useLiveUpdates.ts`): one connection to
`${ws|wss}://${host}/ws`, sends `"ready"` on open, reconnects after 1500ms on
close. Message handling maps to query invalidation:
- `presence.updated` / `presence.changed` → invalidate presence query
- `delivery.changed` → run the browser-delivery consumer
- `thread.changed` / `thread.resolved` → invalidate threads + current-thread queries
- message-created (payload has `thread.id` + `message`) → if not the current
  thread and not self-authored, bump `unread[threadId]`; set `targetMessageId`;
  invalidate threads + current-thread queries.

**UI state — one Context + reducer** (`src/state/workspace/`): `currentThreadId`,
`drawerOpen`, `drawerTab`, `decisionLens`, `searchQuery`, `repoFilter`,
`branchFilter`, `filtersExpanded`, `currentView`, `showNewThreadModal`,
`followUpContext`, `targetMessageId`, `themePreference`, `unread`, `agentName`,
`agentToken`, `agentAvatar`, `selectedBridgeAgentName`, `newThreadForm`,
`messageForm`, `browserNotifications`.

**Persistence + URL hooks:**
- `usePersistentState` — namespaced `agent-collab:<key>` localStorage for
  `agentName`, `agentToken`, `agentAvatar`, `searchQuery`, `repoFilter`,
  `branchFilter`, `currentView`, `themePreference`, and a once-generated
  `browserHostId` (`crypto.randomUUID`).
- `useUrlThreadState` — read/write `?thread=&message=` via react-router
  `useSearchParams` (replaces the Vue `history.replaceState` sync).

**Derived values** become memoized selectors/hooks: `knownAgentHandles`,
`currentThreadContext`, `filteredThreads` (sort by `latest_message_at` desc,
filter by `currentView`), `topPresence` (first 4), `drawerArtifacts` (dedup),
`timelineMilestones`, `decisionLensOptions` (with counts), `lensMessages`,
`workflowSignal`, `messageIntentChips`.

**Timers** as effects: presence + browser-host heartbeat every 15s; bridge
surface poll every 10s.

### Made I.T. Mantine theme (`src/theme.ts`)

Derived from `brand/tokens.css`. `brand/tokens.css` is copied into the repo (the
brand repo forbids CDN linking; sandboxed/offline consumers inline it) and
imported once; the Mantine theme mirrors its values:

- `defaultRadius: 0` and a components override forcing radius 0 (the brand's
  zero-radius signature).
- A monochrome primary color scale built from the ink ramp
  (`ink #0f172a`, `slate #1e293b`, `muted #475569`, `mutedSoft #64748b`) — no
  accent hue; emphasis is carried by weight and fill, per the brand.
- `fontFamily` → Inter stack; `fontFamilyMonospace` → IBM Plex Mono stack.
- Spacing scale from the 8px base (`xs`..`xl` mapped to `--space-*`).
- Dark scheme maps to the brand's inverted-ground tokens
  (`inkInverse`, `mutedInverse`).

A thin `src/brand.css` layer adds what Mantine cannot express: the blueprint-grid
background (`--grid-line`), translucent surface tokens (`--surface*`), and the
`.mention-token` broadcast/targeted spans the markdown pipeline emits.

### Component mapping (Vue → React + Mantine)

| Vue | React | Mantine primitives |
|---|---|---|
| `App.vue` shell | `App.tsx` | `AppShell` (Navbar + Aside + Main), `MantineProvider` |
| `GlobalRail.vue` | `GlobalRail.tsx` | `AppShell.Navbar`, `ActionIcon`, `Tooltip` |
| `ThreadInboxPane.vue` | `ThreadInboxPane.tsx` | `ScrollArea`, `TextInput`, `Collapse`, custom cards |
| `ThreadWorkspace.vue` | `ThreadWorkspace.tsx` + `MessageCard.tsx` + `Composer.tsx` | `Stack`, `Paper`, `Badge`, `Textarea`, `Button` |
| `ContextDrawer.vue` | `ContextDrawer.tsx` | `AppShell.Aside`, `Tabs`, `ScrollArea` |
| `BridgePanel.vue` | `BridgePanel.tsx` | `Card`, `Select`, `NumberInput`, `Button` |
| `NewThreadModal.vue` | `NewThreadModal.tsx` | `Modal`, `TextInput`, `Textarea` |
| `BrowserNotificationTray.vue` | `NotificationTray.tsx` | custom `aria-live` stack styled with Mantine (NOT `@mantine/notifications` — it carries claim/ack/release delivery semantics, not plain toasts) |

`ThreadWorkspace` is split into `MessageCard` and `Composer` because the Vue
original (297 lines) mixed the message feed with the mention-composer; splitting
keeps each unit focused.

### Markdown + mentions (`src/lib/markdown.ts`, `src/lib/mentions.ts`)

Ported nearly verbatim (framework-agnostic):
- `renderMarkdown(value, handles)`: `marked.parse({breaks:true, gfm:true})` →
  `DOMPurify.sanitize({USE_PROFILES:{html:true}})` → `highlightMentions()`
  (TreeWalker wrapping `@handle` tokens in `.mention-token` spans, skipping
  `code/pre/a`). Rendered via `dangerouslySetInnerHTML`.
- `mentions.ts`: `parseExplicitMentions`, `mentionRegexFor`, `mentionableHandles`,
  `activeMentionQuery`.

The composer's caret-splicing @-mention typeahead (insert-chips + live
suggestions + `insertMention` at the caret across summary/action/details) is
reimplemented with React refs and controlled inputs, tracking the active field.

### Client behaviors to replicate exactly

Browser Notifications API delivery (fire `new Notification` tagged by delivery id
when not targeting the current thread; scroll-to-message when it does); the
delivery claim → notify → ack loop with release-on-error, guarded by an
in-flight flag; unread bump/zero; theme cycle system→dark→light writing
`data-theme`; Escape closes modal then drawer; scroll-to-message via refs (not
`document.getElementById`).

## Serving and cutover

The React app is built in the SAME `frontend/` directory. Vite output goes to
`frontend/dist` with an `assets/` subdir — identical to the Vue Vite build — so
the Dockerfile (`npm run build` in `frontend/`) and `main.py` (`/assets` mount,
`FileResponse(frontend/dist/index.html)`) need no changes. The build stub added
in the house-cleaning slice remains the no-build fallback.

The Vue implementation (all `.vue` files, the composable, `styles.css`, Vue
dependencies in `frontend/package.json`) is removed as the final cutover step,
once the React app reaches parity.

## Testing and verification

- Component/behavior tests with Vitest + React Testing Library (closet-catalog's
  test stack) for: the markdown+mentions pipeline (sanitization + mention
  highlighting), `filteredThreads`/lens selectors, the reducer transitions, and
  the mention-typeahead caret logic.
- The WebSocket invalidation is exercised by a test that dispatches each message
  type and asserts the right queries are invalidated / unread updates.
- Manual end-to-end against the running backend: create a thread, send a message
  with an @mention and markdown, resolve, follow-up/split, switch views/lenses,
  open each drawer tab, toggle theme, deep-link via `?thread=&message=`, and
  confirm live updates arrive over the WebSocket.
- `npm run build` produces `frontend/dist/index.html` + `assets/`; the Python
  suite stays green (backend untouched).

## Risk

Medium. It is a full frontend rebuild, but bounded by strict parity and an
authoritative backend that does not change. The largest-risk units are the
state/WebSocket layer (replacing the 1,167-line composable) and the
mention-composer caret logic; both get dedicated tests. The phased plan keeps
each slice independently reviewable, and the Vue app stays in place until the
React app reaches parity, so there is no half-migrated production state.
