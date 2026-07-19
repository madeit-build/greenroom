# agent-collab Frontend React + Mantine Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development for the sequential Foundation and Integration phases, and superpowers:dispatching-parallel-agents (worktree-isolated) for the parallel Feature-Seam phase. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Rebuild the agent-collab Vue frontend as a React 19 + Mantine 8 + TanStack Query app dressed in the Made I.T. brand, at full functional parity, in the same `frontend/` directory.

**Architecture:** A shared platform foundation (scaffold, Mantine theme from brand tokens, ported types, and the complete data layer: query hooks + WebSocket-as-invalidator + a UI-state reducer/context) lands first and fixes every contract. Feature seams (inbox, workspace, context surfaces) then build against those fixed contracts in parallel. A final integration phase wires the seams into the `AppShell`, deletes the Vue implementation, and verifies the build.

**Tech Stack:** React 19, Vite, TypeScript (strict), `@mantine/core` + `@mantine/hooks` v8, `@tanstack/react-query` v5, React Context + `useReducer`, `react-router-dom` v7 (URL params only), `@tabler/icons-react`, `marked` + `dompurify`, `@fontsource/inter` + `@fontsource/ibm-plex-mono`, Vitest + `@testing-library/react` + jsdom.

## Global Constraints

- Parity only. No UX/IA redesign. The current Vue source under `frontend/src/` is the authoritative behavior reference for every ported surface.
- Backend is frozen: no change to the HTTP API, WebSocket protocol, `main.py`, or the Dockerfile. Frontend-only.
- Build stays in `frontend/`; Vite output is `frontend/dist` with an `assets/` subdir (unchanged serving path).
- Brand: `defaultRadius: 0` everywhere; monochrome ink→slate scale as the only color (no accent hue); Inter (sans) + IBM Plex Mono (mono). No CDN font links — fonts come from `@fontsource/*`.
- The Made I.T. Mantine theme is INLINE in `frontend/src/theme/`; do not create a shared package.
- Match closet-catalog conventions: TanStack Query for server state, React Context for UI state (no Zustand/Jotai), feature-folder layout, `src/theme.ts`-style theme module.
- Server is authoritative: WebSocket events invalidate queries; they never carry state into the client cache directly.
- Namespaced localStorage keys: `agent-collab:<key>`.
- TypeScript strict, `noUnusedLocals`, `noUnusedParameters` (as in the current `tsconfig.app.json`).
- Every code step is TDD where behavior is testable; presentational-only steps are verified by the parity reference + a render smoke test.

## Parallelization Map

- **Phase F (Foundation)** — sequential, subagent-driven. Blocks everything. One implementer.
- **Phase S (Feature Seams)** — three seams run IN PARALLEL, each in its own git worktree, after Phase F merges:
  - **Seam A — Inbox:** `GlobalRail`, `ThreadInboxPane`
  - **Seam B — Workspace:** `markdown`/`mentions` libs, `ThreadWorkspace`, `MessageCard`, `Composer`
  - **Seam C — Context surfaces:** `ContextDrawer`, `BridgePanel`, `NewThreadModal`, `NotificationTray`
  Seams touch disjoint files under `frontend/src/features/*` and import only the frozen Phase-F contracts, so they do not conflict.
- **Phase I (Integration + Cutover)** — sequential, after all seams merge. One implementer.

---

## Phase F — Platform Foundation (sequential)

### Task F1: Scaffold React + Vite + deps in `frontend/`

**Files:**
- Modify: `frontend/package.json` (replace Vue deps/scripts with React stack)
- Create: `frontend/tsconfig.json`, `frontend/tsconfig.app.json`, `frontend/tsconfig.node.json`
- Modify: `frontend/vite.config.ts` (React plugin; keep dev proxy + alias + build outDir)
- Modify: `frontend/index.html` (mount `#root`, load `/src/main.tsx`)
- Create: `frontend/src/vite-env.d.ts`

**Interfaces:**
- Produces: a buildable React app skeleton; `@/*` alias → `frontend/src/*`; dev proxy to `http://127.0.0.1:8061` including `/ws`, `/bridge`, `/agents`, `/session`, `/presence`, `/threads`, `/health`.

- [ ] **Step 1: Replace `frontend/package.json`**

```json
{
  "name": "agent-collab-frontend",
  "private": true,
  "version": "0.2.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@fontsource/inter": "^5.2.8",
    "@fontsource/ibm-plex-mono": "^5.2.8",
    "@mantine/core": "^8.3.1",
    "@mantine/hooks": "^8.3.1",
    "@tabler/icons-react": "^3.30.0",
    "@tanstack/react-query": "^5.67.0",
    "dompurify": "^3.3.3",
    "marked": "^17.0.5",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.3.0"
  },
  "devDependencies": {
    "@testing-library/jest-dom": "^6.6.3",
    "@testing-library/react": "^16.2.0",
    "@testing-library/user-event": "^14.6.1",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.4",
    "jsdom": "^26.0.0",
    "typescript": "^5.8.3",
    "vite": "^6.2.4",
    "vitest": "^3.0.9"
  }
}
```

- [ ] **Step 2: Write `frontend/vite.config.ts`**

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/health": "http://127.0.0.1:8061",
      "/session": "http://127.0.0.1:8061",
      "/presence": "http://127.0.0.1:8061",
      "/threads": "http://127.0.0.1:8061",
      "/bridge": "http://127.0.0.1:8061",
      "/agents": "http://127.0.0.1:8061",
      "/ws": { target: "ws://127.0.0.1:8061", ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
  test: { environment: "jsdom", globals: true, setupFiles: ["./src/test/setup.ts"] },
});
```

- [ ] **Step 3: Write the three tsconfig files**

`frontend/tsconfig.json`:
```json
{
  "files": [],
  "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }]
}
```

`frontend/tsconfig.app.json` (mirror the current strict options, swap Vue for React JSX):
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "module": "ESNext",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "skipLibCheck": true,
    "moduleResolution": "Bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "moduleDetection": "force",
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "types": ["vitest/globals", "@testing-library/jest-dom"],
    "baseUrl": ".",
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["src"]
}
```

`frontend/tsconfig.node.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "Bundler",
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "moduleDetection": "force",
    "noEmit": true,
    "strict": true
  },
  "include": ["vite.config.ts"]
}
```

- [ ] **Step 4: Write `frontend/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>agent-collab</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 5: Write `frontend/src/vite-env.d.ts`**

```ts
/// <reference types="vite/client" />
```

- [ ] **Step 6: Install and verify the toolchain builds an empty app**

Create a throwaway `frontend/src/main.tsx` that renders `null`, then:
Run: `cd frontend && npm install && npm run build`
Expected: `tsc -b` passes and `dist/index.html` is produced. (The real `main.tsx` lands in F4.)

- [ ] **Step 7: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/vite.config.ts frontend/tsconfig*.json frontend/index.html frontend/src/vite-env.d.ts frontend/src/main.tsx
git commit -m "feat(frontend): scaffold React + Vite + Mantine toolchain"
```

### Task F2: Port domain types + test setup

**Files:**
- Create: `frontend/src/types.ts` (copy of the current `frontend/src/types.ts`, verbatim — it is framework-agnostic)
- Create: `frontend/src/test/setup.ts`

**Interfaces:**
- Produces: all domain interfaces (`ThreadRecord`, `MessageRecord`, `ThreadDetail`, `PresenceRecord`, `AgentDeliveryRecord`, `BridgeStatusRecord`, `BridgeEventRecord`, `BridgeRuntimeConfigRecord`, `SessionConfig`, `HostContractRecord`, and the UI enums `WorkflowTone`, `DrawerTab`, `ViewMode`, `ThemePreference`, `DecisionLens`), consumed by every later task.

- [ ] **Step 1: Copy the existing types file verbatim**

Copy `frontend/src/types.ts` (the current Vue app's, 198 lines) unchanged — it has no Vue imports. Keep it as `frontend/src/types.ts`.

- [ ] **Step 2: Write `frontend/src/test/setup.ts`**

```ts
import "@testing-library/jest-dom/vitest";
```

- [ ] **Step 3: Verify it compiles**

Run: `cd frontend && npx tsc -b`
Expected: passes, no errors.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/types.ts frontend/src/test/setup.ts
git commit -m "feat(frontend): port domain types and test setup"
```

### Task F3: Made I.T. Mantine theme + brand CSS

**Files:**
- Create: `frontend/src/theme/tokens.ts` (the monochrome ink scale + brand values)
- Create: `frontend/src/theme/theme.ts` (the Mantine `createTheme`)
- Create: `frontend/src/theme/brand.css` (grid motif, surfaces, mention tokens)
- Create: `frontend/src/theme/theme.test.ts`

**Interfaces:**
- Produces: `export const theme` (Mantine theme), `export const inkScale` (10-tuple). Consumed by F4 and every component.

- [ ] **Step 1: Write the failing test**

`frontend/src/theme/theme.test.ts`:
```ts
import { describe, expect, test } from "vitest";
import { theme } from "./theme";

describe("Made I.T. theme", () => {
  test("uses zero radius as the brand signature", () => {
    expect(theme.defaultRadius).toBe(0);
  });
  test("primary color is the monochrome ink scale, no accent hue", () => {
    expect(theme.primaryColor).toBe("ink");
    expect(theme.colors?.ink).toHaveLength(10);
  });
  test("uses Inter for sans and IBM Plex Mono for mono", () => {
    expect(theme.fontFamily).toContain("Inter");
    expect(theme.fontFamilyMonospace).toContain("IBM Plex Mono");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/theme/theme.test.ts`
Expected: FAIL — `./theme` not found.

- [ ] **Step 3: Write `frontend/src/theme/tokens.ts`**

```ts
// Monochrome ink ramp. The brand's chosen values (#0f172a/#1e293b/#475569/#64748b)
// are points on the Tailwind slate ramp; the full ramp gives Mantine its 10 shades.
import type { MantineColorsTuple } from "@mantine/core";

export const inkScale: MantineColorsTuple = [
  "#f8fafc", "#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8",
  "#64748b", "#475569", "#334155", "#1e293b", "#0f172a",
];

export const brand = {
  fontSans: '"Inter", "SF Pro Display", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  fontMono: '"IBM Plex Mono", "SFMono-Regular", "SF Mono", Consolas, "Liberation Mono", monospace',
  space: { xs: "8px", sm: "16px", md: "24px", lg: "32px", xl: "48px" },
} as const;
```

- [ ] **Step 4: Write `frontend/src/theme/theme.ts`**

```ts
import { createTheme } from "@mantine/core";
import { brand, inkScale } from "./tokens";

export const theme = createTheme({
  colors: { ink: inkScale },
  primaryColor: "ink",
  primaryShade: { light: 9, dark: 0 },
  defaultRadius: 0,
  fontFamily: brand.fontSans,
  fontFamilyMonospace: brand.fontMono,
  headings: { fontFamily: brand.fontSans },
  spacing: brand.space,
  components: {
    Paper: { defaultProps: { radius: 0 } },
    Button: { defaultProps: { radius: 0 } },
    Card: { defaultProps: { radius: 0 } },
    Modal: { defaultProps: { radius: 0 } },
    Input: { defaultProps: { radius: 0 } },
  },
});
```

- [ ] **Step 5: Write `frontend/src/theme/brand.css`**

```css
:root {
  --grid-line: rgba(15, 23, 42, 0.045);
  --surface: rgba(255, 255, 255, 0.8);
  --surface-control: rgba(255, 255, 255, 0.7);
  --surface-control-hover: rgba(255, 255, 255, 0.92);
  --border: rgba(15, 23, 42, 0.12);
  --border-strong: rgba(15, 23, 42, 0.2);
}
body {
  background-color: #ffffff;
  background-image:
    linear-gradient(var(--grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line) 1px, transparent 1px);
  background-size: 24px 24px;
}
.mention-token { font-weight: 600; }
.mention-token.broadcast { color: #475569; }
.mention-token.targeted { color: #0f172a; text-decoration: underline; }
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd frontend && npx vitest run src/theme/theme.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 7: Commit**

```bash
git add frontend/src/theme/
git commit -m "feat(frontend): Made I.T. Mantine theme and brand CSS from tokens"
```

### Task F4: App entrypoint + provider tree + AppShell skeleton

**Files:**
- Create: `frontend/src/main.tsx` (real entry; replaces the F1 throwaway)
- Create: `frontend/src/App.tsx` (AppShell skeleton with named region slots)
- Create: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: `theme` (F3), the providers.
- Produces: `App` rendering a Mantine `AppShell` with `navbar`, `main`, and `aside` regions and a topbar `header`. Region contents are placeholder slots that Phase-S seams fill by importing their feature components. Exposes `QueryClientProvider`, `MantineProvider`, `BrowserRouter`, and the workspace context provider (F7) so seams can call the hooks.

- [ ] **Step 1: Write the failing test**

`frontend/src/App.test.tsx`:
```tsx
import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import App from "./App";

describe("App shell", () => {
  test("renders the agent-collab brand in the header", () => {
    render(<App />);
    expect(screen.getByText("agent-collab")).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/App.test.tsx`
Expected: FAIL — `./App` not found.

- [ ] **Step 3: Write `frontend/src/main.tsx`**

```tsx
import "@mantine/core/styles.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./theme/brand.css";

import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MantineProvider } from "@mantine/core";

import { theme } from "./theme/theme";
import App from "./App";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 5_000 } },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </MantineProvider>
  </React.StrictMode>,
);
```

- [ ] **Step 4: Write `frontend/src/App.tsx` skeleton**

```tsx
import { AppShell, Group, Text } from "@mantine/core";

export default function App() {
  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 72, breakpoint: 0 }}
      aside={{ width: 360, breakpoint: 0, collapsed: { desktop: false, mobile: true } }}
      padding={0}
    >
      <AppShell.Header>
        <Group h="100%" px="sm" justify="space-between">
          <Text fw={700} ff="var(--mantine-font-family-monospace)">agent-collab</Text>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar>{/* Seam A: GlobalRail */}</AppShell.Navbar>
      <AppShell.Main>{/* Seam A: ThreadInboxPane + Seam B: ThreadWorkspace */}</AppShell.Main>
      <AppShell.Aside>{/* Seam C: ContextDrawer */}</AppShell.Aside>
    </AppShell>
  );
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd frontend && npx vitest run src/App.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/main.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat(frontend): app entrypoint, provider tree, AppShell skeleton"
```

### Task F5: API client + server-state query/mutation hooks

**Files:**
- Create: `frontend/src/lib/api/client.ts` (`apiFetch`, query-key factory)
- Create: `frontend/src/lib/api/queries.ts` (all `useQuery` hooks)
- Create: `frontend/src/lib/api/mutations.ts` (all `useMutation` hooks)
- Create: `frontend/src/lib/api/client.test.ts`

**Interfaces:**
- Consumes: types (F2), identity from the workspace store (F7) via a passed-in accessor.
- Produces:
  - `apiFetch<T>(path: string, init?: RequestInit & { identity?: Identity }): Promise<T>`
  - `queryKeys` factory: `threads(filters)`, `thread(id)`, `presence()`, `bridgeStatus()`, `bridgeConfig(agent)`, `bridgeEvents(agent)`, `sessionConfig()`.
  - Query hooks: `useSessionConfig()`, `useThreads(filters)`, `useThread(id | null)`, `usePresence()`, `useBridgeStatus()`, `useBridgeConfig(agent)`, `useBridgeEvents(agent)`.
  - Mutation hooks: `useCreateThread()`, `useSendMessage()`, `useResolveThread()`, `useMarkRead()`, `useSaveBridgeConfig()`, `useHeartbeatPresence()`, `useHeartbeatHost()`, `useClaimDelivery()`, `useAckDelivery()`, `useReleaseDelivery()`.
  - Endpoint paths exactly per the spec's API table.

- [ ] **Step 1: Write the failing test for `apiFetch`**

`frontend/src/lib/api/client.test.ts`:
```ts
import { describe, expect, test, vi, beforeEach } from "vitest";
import { apiFetch } from "./client";

describe("apiFetch", () => {
  beforeEach(() => vi.restoreAllMocks());

  test("sends identity headers and parses JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await apiFetch<{ ok: boolean }>("/threads", { identity: { name: "wren", token: "t" } });
    expect(result).toEqual({ ok: true });
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get("X-Agent-Name")).toBe("wren");
    expect(headers.get("X-Agent-Token")).toBe("t");
  });

  test("throws payload.detail on non-ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "nope" }), { status: 400 }),
    ));
    await expect(apiFetch("/threads")).rejects.toThrow("nope");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/lib/api/client.test.ts`
Expected: FAIL — `./client` not found.

- [ ] **Step 3: Implement `frontend/src/lib/api/client.ts`**

```ts
export interface Identity { name: string; token: string; }

export async function apiFetch<T>(
  path: string,
  init: (RequestInit & { identity?: Identity }) = {},
): Promise<T> {
  const { identity, headers, ...rest } = init;
  const merged = new Headers(headers);
  merged.set("Content-Type", "application/json");
  if (identity?.name) merged.set("X-Agent-Name", identity.name);
  if (identity?.token) merged.set("X-Agent-Token", identity.token);
  const response = await fetch(path, { ...rest, headers: merged });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.detail ?? `Request failed: ${response.status}`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const queryKeys = {
  sessionConfig: () => ["session-config"] as const,
  threads: (f: { topic?: string; repo?: string; branch?: string }) => ["threads", f] as const,
  thread: (id: string) => ["thread", id] as const,
  presence: () => ["presence"] as const,
  bridgeStatus: () => ["bridge", "status"] as const,
  bridgeConfig: (agent: string) => ["bridge", "config", agent] as const,
  bridgeEvents: (agent: string) => ["bridge", "events", agent] as const,
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend && npx vitest run src/lib/api/client.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Implement the query hooks (`queries.ts`) and mutation hooks (`mutations.ts`)**

Build one `useQuery`/`useMutation` per endpoint in the spec's API table, keyed via `queryKeys`, using `apiFetch` with the identity from the workspace store (F7, `useIdentity()`). Follow this shape for every hook (example shown for two; repeat for all endpoints listed in Interfaces, with the exact paths from the spec):

```ts
// queries.ts
import { useQuery } from "@tanstack/react-query";
import { apiFetch, queryKeys } from "./client";
import { useIdentity } from "@/state/workspace/context";
import type { ThreadRecord, ThreadDetail, PresenceRecord } from "@/types";

export function useThreads(filters: { topic?: string; repo?: string; branch?: string }) {
  const identity = useIdentity();
  const params = new URLSearchParams({ limit: "200" });
  if (filters.topic) params.set("topic", filters.topic);
  if (filters.repo) params.set("repo", filters.repo);
  if (filters.branch) params.set("branch", filters.branch);
  return useQuery({
    queryKey: queryKeys.threads(filters),
    queryFn: () => apiFetch<ThreadRecord[]>(`/threads?${params}`, { identity }),
  });
}

export function useThread(id: string | null) {
  const identity = useIdentity();
  return useQuery({
    queryKey: id ? queryKeys.thread(id) : ["thread", "none"],
    queryFn: () => apiFetch<ThreadDetail>(`/threads/${id}`, { identity }),
    enabled: id != null,
  });
}
```

```ts
// mutations.ts
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, queryKeys } from "./client";
import { useIdentity } from "@/state/workspace/context";
import type { MessageCreateRequest, MessageRecord } from "@/types";

export function useSendMessage(threadId: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MessageCreateRequest) =>
      apiFetch<MessageRecord>(`/threads/${threadId}/messages`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: queryKeys.thread(threadId) }); },
  });
}
```

The full set to implement (paths verbatim from the spec API table): `useSessionConfig` (`GET /session/config`), `usePresence` (`GET /presence`), `useBridgeStatus` (`GET /bridge/status`), `useBridgeConfig` (`GET /bridge/config?agent_name=`), `useBridgeEvents` (`GET /bridge/events?agent_name=&limit=30`), `useCreateThread` (`POST /threads`), `useResolveThread` (`POST /threads/{id}/resolve`), `useMarkRead` (`POST /threads/{id}/read?last_read_message_id=`), `useSaveBridgeConfig` (`PUT /bridge/config`), `useHeartbeatPresence` (`POST /presence/heartbeat`), `useHeartbeatHost` (`POST /agents/{agent}/hosts/heartbeat`), `useClaimDelivery` (`POST /agents/{agent}/deliveries/claim?host_id=`), `useAckDelivery` (`POST /agents/{agent}/deliveries/{id}/ack?host_id=`), `useReleaseDelivery` (`POST /agents/{agent}/deliveries/{id}/release?host_id=`).

- [ ] **Step 6: Write and run a smoke test that each hook module type-checks and exports the named hooks**

`frontend/src/lib/api/exports.test.ts`:
```ts
import { describe, expect, test } from "vitest";
import * as queries from "./queries";
import * as mutations from "./mutations";

describe("api hook surface", () => {
  test("query hooks exist", () => {
    for (const name of ["useSessionConfig","useThreads","useThread","usePresence","useBridgeStatus","useBridgeConfig","useBridgeEvents"])
      expect(typeof (queries as Record<string, unknown>)[name]).toBe("function");
  });
  test("mutation hooks exist", () => {
    for (const name of ["useCreateThread","useSendMessage","useResolveThread","useMarkRead","useSaveBridgeConfig","useHeartbeatPresence","useHeartbeatHost","useClaimDelivery","useAckDelivery","useReleaseDelivery"])
      expect(typeof (mutations as Record<string, unknown>)[name]).toBe("function");
  });
});
```
Run: `cd frontend && npx vitest run src/lib/api/`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/lib/api/
git commit -m "feat(frontend): api client, query and mutation hooks"
```

### Task F6: WebSocket live-updates hook (invalidator)

**Files:**
- Create: `frontend/src/lib/useLiveUpdates.ts`
- Create: `frontend/src/lib/useLiveUpdates.test.ts`

**Interfaces:**
- Consumes: `queryKeys` (F5), `useQueryClient`, the workspace dispatch (F7) for unread + `targetMessageId`, a delivery-consumer callback (F7/Seam C).
- Produces: `useLiveUpdates({ currentThreadId, agentName, onDeliveryChanged })` — opens one WS, dispatches invalidations per message type, reconnects after 1500ms. Exposes a `connectionStatus` string.

- [ ] **Step 1: Write the failing test** — dispatch each message type into the handler and assert the resulting invalidation/side-effect. Use a fake WebSocket and a real `QueryClient` spy on `invalidateQueries`.

```ts
import { describe, expect, test, vi } from "vitest";
import { handleLiveMessage } from "./useLiveUpdates";

test("thread.changed invalidates threads and current thread", () => {
  const invalidate = vi.fn();
  handleLiveMessage(
    { type: "thread.changed" },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(invalidate).toHaveBeenCalledWith(["threads"]);
  expect(invalidate).toHaveBeenCalledWith(["thread", "T1"]);
});

test("foreign message on another thread bumps unread", () => {
  const bumpUnread = vi.fn();
  handleLiveMessage(
    { thread: { id: "T2" }, message: { author: "dex" } },
    { invalidate: vi.fn(), currentThreadId: "T1", agentName: "wren", bumpUnread, setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(bumpUnread).toHaveBeenCalledWith("T2");
});
```

- [ ] **Step 2: Run it to verify it fails.** Run: `cd frontend && npx vitest run src/lib/useLiveUpdates.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement `handleLiveMessage` (pure) + `useLiveUpdates` (effect wrapper).** `handleLiveMessage` switches on `payload.type` (`presence.updated`/`presence.changed` → invalidate presence; `delivery.changed` → `onDeliveryChanged()`; `thread.changed`/`thread.resolved` → invalidate `["threads"]` + `["thread", currentThreadId]`) and the default message-created branch (payload has `thread.id` + `message`: if `thread.id !== currentThreadId` and `message.author !== agentName` → `bumpUnread(thread.id)`; `setTarget(message.id)`; invalidate threads + current thread). `useLiveUpdates` owns the `WebSocket`, sends `"ready"` on open, sets `connectionStatus`, reconnects after 1500ms, and cleans up on unmount.

- [ ] **Step 4: Run the test to verify it passes.** Expected: PASS.

- [ ] **Step 5: Commit.**
```bash
git add frontend/src/lib/useLiveUpdates.ts frontend/src/lib/useLiveUpdates.test.ts
git commit -m "feat(frontend): websocket live-updates invalidator"
```

### Task F7: UI-state reducer, context, persistence + URL hooks

**Files:**
- Create: `frontend/src/state/workspace/reducer.ts`, `state.ts` (initial state + `WorkspaceState`/`WorkspaceAction` types)
- Create: `frontend/src/state/workspace/context.tsx` (`WorkspaceProvider`, `useWorkspace`, `useIdentity`)
- Create: `frontend/src/state/usePersistentState.ts`, `frontend/src/state/useUrlThreadState.ts`
- Create: `frontend/src/state/workspace/reducer.test.ts`

**Interfaces:**
- Produces:
  - `WorkspaceState` (every UI-state field from the spec), `WorkspaceAction` union, `reducer`.
  - `WorkspaceProvider`, `useWorkspace(): { state, dispatch }`, `useIdentity(): Identity`.
  - `usePersistentState<T>(key, initial)` — namespaced `agent-collab:<key>` localStorage.
  - `useUrlThreadState()` — `{ threadId, messageId, setThreadTarget }` via react-router `useSearchParams`.
- Consumed by F5 (`useIdentity`), F6 (dispatch), and every seam.

- [ ] **Step 1: Write the failing reducer test** — cover the load-bearing transitions: `SELECT_THREAD` sets `currentThreadId`, clears unread for it, resets lens to `all`; `BUMP_UNREAD` increments; `SET_VIEW` to `archive` forces `drawerTab='insights'`; `OPEN_FOLLOW_UP` sets `followUpContext` + opens modal; `TOGGLE_THEME` cycles system→dark→light→system.

```ts
import { describe, expect, test } from "vitest";
import { reducer, initialState } from "./reducer";

test("SELECT_THREAD clears that thread's unread and resets lens", () => {
  const s = { ...initialState, unread: { T1: 3 }, decisionLens: "decisions" as const };
  const next = reducer(s, { type: "SELECT_THREAD", threadId: "T1", messageId: null });
  expect(next.currentThreadId).toBe("T1");
  expect(next.unread.T1).toBeUndefined();
  expect(next.decisionLens).toBe("all");
});

test("TOGGLE_THEME cycles system -> dark -> light -> system", () => {
  let s = { ...initialState, themePreference: "system" as const };
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("dark");
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("light");
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("system");
});
```

- [ ] **Step 2: Run it to verify it fails.** Run: `cd frontend && npx vitest run src/state/workspace/reducer.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement `state.ts`, `reducer.ts`, `context.tsx`, and the two hooks.** `WorkspaceState` carries every UI field named in the spec's UI-state list. The reducer implements each action purely. `WorkspaceProvider` wires `useReducer`, rehydrates persisted fields via `usePersistentState`, and exposes `useIdentity` deriving `{ name: agentName, token: agentToken }`. `usePersistentState` reads/writes `localStorage["agent-collab:"+key]`. `useUrlThreadState` reads/writes `?thread=&message=` via `useSearchParams`.

- [ ] **Step 4: Run the test to verify it passes.** Expected: PASS.

- [ ] **Step 5: Wire `WorkspaceProvider` into `main.tsx`** (inside `QueryClientProvider`, outside `App`). Run `npx vitest run src/App.test.tsx` to confirm the shell still renders. Commit.
```bash
git add frontend/src/state/ frontend/src/main.tsx
git commit -m "feat(frontend): workspace reducer, context, persistence and url hooks"
```

---

## Phase S — Feature Seams (PARALLEL, worktree-isolated)

Each seam starts from the merged Phase-F head, in its own worktree, and imports ONLY the frozen F-contracts (types, theme, query/mutation hooks, `useWorkspace`, `useLiveUpdates`). The `markdown`/`mentions` libs are produced and consumed entirely within Seam B (no other seam renders markdown), so there is no cross-seam import. Each seam owns files under its own `frontend/src/features/<seam>/` directory and does not edit `App.tsx` (Integration wires them). Selectors a seam needs that aren't in F7 (e.g. `filteredThreads`, `timelineMilestones`, `decisionLensOptions`) are implemented as pure functions in the seam's own `selectors.ts` and unit-tested there; Integration promotes any shared selector if two seams need it.

### Seam A — Inbox (`frontend/src/features/inbox/`)

**Parity references:** `frontend/src/components/GlobalRail.vue` (61 lines), `frontend/src/components/ThreadInboxPane.vue` (156 lines), and the `filteredThreads`/`workflowSignal`/`mentionBadges` logic in `useAgentCollabWorkspace.ts`.

**Files:** `GlobalRail.tsx`, `ThreadInboxPane.tsx`, `ThreadCard.tsx`, `selectors.ts` (`filteredThreads`, `workflowSignal`, `mentionBadges`), plus `*.test.tsx`/`selectors.test.ts`.

**Contract consumed:** `useThreads(filters)`, `useWorkspace()` (view, filters, currentThreadId, unread), types.

- [ ] **Task A1 — `selectors.ts` (TDD).** Port `filteredThreads` (sort by `latest_message_at` desc, filter by `ViewMode`), `workflowSignal` (→ `{label, tone}`), and `mentionBadges` (`@all`/`@you`/`@handle`/`action`). Write unit tests first covering each `ViewMode` and each workflow tone, using fixture `ThreadRecord`s. Commit.
- [ ] **Task A2 — `GlobalRail.tsx` (TDD render).** `AppShell.Navbar` of `ActionIcon` + `Tooltip` for the 5 view modes + Settings; dispatches `SET_VIEW`/opens drawer on `session`. Test: clicking a mode dispatches the right action (spy on dispatch via a test provider). Commit.
- [ ] **Task A3 — `ThreadInboxPane.tsx` + `ThreadCard.tsx` (TDD render).** Search + collapsible repo/branch filters (`TextInput`, `Collapse`), view title/count, scrollable list of `ThreadCard`s (workflow pill, relative time, topic, summary, mention/action badges, author avatar, repo, message + unread counts). Test: renders N cards for N threads, shows the unread badge, calls `SELECT_THREAD` on click. Commit.

### Seam B — Workspace (`frontend/src/features/workspace/` + `frontend/src/lib/`)

**Parity references:** `frontend/src/components/ThreadWorkspace.vue` (297 lines), `frontend/src/utils/markdown.ts` (64), `frontend/src/utils/mentions.ts` (59), and the composer/mention logic in `useAgentCollabWorkspace.ts`.

**Files:** `frontend/src/lib/markdown.ts`, `frontend/src/lib/mentions.ts` (framework-agnostic ports), `ThreadWorkspace.tsx`, `MessageCard.tsx`, `Composer.tsx`, `timeline.ts` (milestones), plus tests.

**Contract consumed:** `useThread(id)`, `useSendMessage`, `useResolveThread`, `useWorkspace()`, types.

- [ ] **Task B1 — `mentions.ts` (TDD, verbatim port).** Port `parseExplicitMentions`, `mentionRegexFor`, `mentionableHandles`, `activeMentionQuery`. Bring the existing Vue unit behavior across; write tests for targeted vs broadcast parsing and the trailing-`@partial` caret extraction. Commit.
- [ ] **Task B2 — `markdown.ts` (TDD).** `renderMarkdown(value, handles)`: `marked.parse({breaks:true,gfm:true})` → `DOMPurify.sanitize({USE_PROFILES:{html:true}})` → `highlightMentions` (TreeWalker wrapping `@handle` in `.mention-token` spans, skipping `code/pre/a`). Tests: a `<script>` payload is sanitized out; an `@wren` handle becomes a `.mention-token.targeted` span; `@all` becomes `.broadcast`. Commit.
- [ ] **Task B3 — `MessageCard.tsx` (TDD render).** Author/avatar/timestamp, Split-Thread button (→ `OPEN_FOLLOW_UP`), summary, intent chips, Details + Action via `renderMarkdown` in `dangerouslySetInnerHTML`, artifact chips (link if URL else copy). Test: renders sanitized markdown, mention span present, Split dispatches follow-up. Commit.
- [ ] **Task B4 — `Composer.tsx` (TDD).** Fields summary/action/details/artifacts; @-mention insert-chips + live typeahead using `activeMentionQuery`; `insertMention` splices the token at the caret in the active field. Test: typing `@wr` surfaces the `wren` suggestion; selecting it splices `@wren ` at the caret in the focused field. Commit.
- [ ] **Task B5 — `ThreadWorkspace.tsx` + `timeline.ts` (TDD).** Header (repo/time, topic, summary, follow-up context banner, workflow pill + tags/branch pills, Thread-Map + Resolve buttons), the `lensMessages` feed of `MessageCard`s, the `Composer`. `timeline.ts` builds milestones (kickoff/decision/action/follow-up/resolution). Test: `timeline.ts` milestone derivation; workspace renders the message feed and wires Resolve → `useResolveThread`. Commit.

### Seam C — Context surfaces (`frontend/src/features/context/`)

**Parity references:** `frontend/src/components/ContextDrawer.vue` (260), `frontend/src/components/BridgePanel.vue` (175), `frontend/src/components/NewThreadModal.vue` (55), `frontend/src/components/BrowserNotificationTray.vue` (37), and the delivery/bridge logic in `useAgentCollabWorkspace.ts`.

**Files:** `ContextDrawer.tsx`, `BridgePanel.tsx`, `NewThreadModal.tsx`, `NotificationTray.tsx`, `useBrowserDeliveries.ts` (claim→notify→ack loop + Notification API), `drawerSelectors.ts` (`drawerArtifacts`, `decisionLensOptions`), plus tests.

**Contract consumed:** `useThread`, `useBridgeStatus/Config/Events`, `useSaveBridgeConfig`, `useCreateThread`, the delivery mutations (`useClaimDelivery`/`useAckDelivery`/`useReleaseDelivery`/`useHeartbeatHost`), `useWorkspace()`, types.

- [ ] **Task C1 — `drawerSelectors.ts` (TDD).** `drawerArtifacts` (dedup across messages) and `decisionLensOptions` (counts per lens). Unit tests with fixtures. Commit.
- [ ] **Task C2 — `ContextDrawer.tsx` (TDD render).** `AppShell.Aside` sub-rail + `Tabs`: map (timeline milestones, click→jump), session (identity form → dispatch identity setters), lenses (picker with counts), artifacts (dedup list), bridge (renders `BridgePanel`), insights (placeholder). Test: switching tabs renders the right panel; identity form dispatches setters. Commit.
- [ ] **Task C3 — `BridgePanel.tsx` (TDD render).** Observed-agents list (selectable), settings form (`Select` notify/poke modes, `NumberInput` cooldowns, CSV `direct_mention_names`) editing a draft, Save → `useSaveBridgeConfig`; recent events log. Test: editing the draft + Save calls the mutation with the edited config. Commit.
- [ ] **Task C4 — `NewThreadModal.tsx` (TDD render).** `Modal`, dual-mode (New vs Split with source banner when `followUpContext` set); fields topic/summary/repo/branch/tags/initial*; Create → `useCreateThread`. Test: submit calls the mutation with the form; Split mode shows the source banner. Commit.
- [ ] **Task C5 — `NotificationTray.tsx` + `useBrowserDeliveries.ts` (TDD).** Custom `aria-live="polite"` toast stack of `AgentDeliveryRecord`s (Dismiss / Open). `useBrowserDeliveries` runs the claim→notify→ack loop guarded by an in-flight flag, releases on error, treats "No pending delivery found" as a clean stop, fires `new Notification` (tagged by delivery id) when the delivery does not target the current thread. Test (pure loop logic): claim→notify→ack ordering; release-on-error; clean stop on empty. Commit.

---

## Phase I — Integration + Cutover (sequential)

### Task I1: Wire seams into the AppShell

**Files:** Modify `frontend/src/App.tsx` (import the three seams' entry components into the Navbar / Main / Aside regions + topbar presence cluster, theme toggle, New-Thread button); add `useLiveUpdates` + heartbeat/bridge-poll effects at the App level; promote any selector two seams both needed into `frontend/src/lib/selectors.ts`.

- [ ] **Step 1 (TDD):** Write an integration render test: `App` shows the rail, an empty inbox state, and the "no thread selected" workspace; mount with a mocked `QueryClient` seeded with two threads and assert both appear in the inbox. Run — expect FAIL (regions still empty).
- [ ] **Step 2:** Fill the three `AppShell` regions with `GlobalRail`, `ThreadInboxPane` + `ThreadWorkspace`, and `ContextDrawer`; render `NotificationTray` and `NewThreadModal`; add the topbar (brand, `connectionStatus` from `useLiveUpdates`, `topPresence` avatars, theme toggle, New-Thread). Mount the 15s heartbeat + 10s bridge-poll effects and the Escape-key handler.
- [ ] **Step 3:** Run the integration test + the full suite: `cd frontend && npm run test`. Expect PASS.
- [ ] **Step 4:** Manual E2E against the backend (see spec's verification list). Commit.

### Task I2: Delete the Vue implementation

**Files:** Delete all `frontend/src/**/*.vue`, `frontend/src/composables/`, `frontend/src/utils/` (Vue copies — the React ports live under `src/lib/`), `frontend/src/styles.css`, `frontend/src/main.ts`, and any Vue-only leftovers; remove residual Vue devDeps if any survived F1.

- [ ] **Step 1:** `git rm` the Vue files (explicit paths — never `git add -A`; the repo has untracked strays).
- [ ] **Step 2:** `grep -rn 'vue\|\.vue\|composables\|useAgentCollabWorkspace' frontend/src` → expect no hits.
- [ ] **Step 3:** `cd frontend && npm run build` → `dist/index.html` + `assets/` produced; `npm run test` green. Commit.

### Task I3: Verify the box serving path end to end

- [ ] **Step 1:** Confirm `frontend/dist/index.html` + `frontend/dist/assets/` exist after build (the shape `main.py` serves).
- [ ] **Step 2:** From the repo root, run the Python suite (`uv run python -m pytest`) — expect unchanged green (backend untouched).
- [ ] **Step 3:** Confirm no changes to `Dockerfile` or `main.py` were needed. Commit any final docs note. Push + open PR.

## Self-Review Notes

- Every spec section maps to a task: stack (F1), types (F2), theme (F3), providers/shell (F4), server-state hooks (F5), WS invalidator (F6), UI state/persistence/URL (F7), component mapping (Seams A/B/C), markdown+mentions (B1/B2), client behaviors (B/C + I1), serving/cutover (I1-I3).
- The Vue source files are the parity reference for pixel/behavior detail, cited per seam — this is intentional for a parity migration and is not a placeholder.
- Cross-seam dependency: Seam B produces `src/lib/markdown.ts` + `mentions.ts`, which Seam A/C do not need but Seam B's own components do; no seam imports another seam's `features/` files. If scheduling requires it, land B1/B2 (the libs) in Phase F instead — they are framework-agnostic and dependency-free.
