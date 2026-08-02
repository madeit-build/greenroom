# Greenroom TUI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a terminal client that lets a human watch the room, reply, resolve, and start threads without leaving their terminal, alongside the existing web app.

**Architecture:** A new `@greenroom/client` package is extracted from `src/bridge-daemon/` and owns everything non-visual: the reconnecting WebSocket, credential storage, typed REST calls, and mention matching. A new `@greenroom/tui` package renders it with Ink. `bridge-daemon` keeps only its ambient-notification job and consumes the shared client. The client knows nothing about rendering; the TUI knows nothing about HTTP.

**Tech Stack:** TypeScript (ES2022, NodeNext, strict), Node 24+, Ink 7, ink-testing-library 4, vitest 4, `ws` 8, npm workspaces.

Design spec: `docs/specs/2026-08-02-greenroom-tui-design.md`.

## Global Constraints

- **Node:** `>=24`. Verified local: v26.5.1.
- **Pinned deps:** `ink@^7.1.1`, `ink-testing-library@^4.0.0`, `vitest@^4.1.10`, `ws@^8.18.3`, `react@^19`. Versions confirmed against the registry on 2026-08-02.
- **tsconfig for every new package** matches `src/mcp-server/tsconfig.json` exactly: `target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, `outDir: dist`, `rootDir: src`, `strict: true`, `esModuleInterop: true`, `skipLibCheck: true`, `forceConsistentCasingInFileNames: true`, `include: ["src/**/*.ts"]`, `exclude: ["src/**/*.test.ts", "src/**/*.test.tsx"]`. Both exclude patterns are required even in packages that have no `.tsx` today, so a later test file cannot silently compile into `dist`.
- **Never run a typecheck whose `include` you have not confirmed is non-empty.** A root tsconfig with project references and `files: []` makes bare `tsc --noEmit` exit 0 having checked nothing; that has shipped a non-compiling branch here before. Per-package `tsc -p tsconfig.json --noEmit` is fine because its `include` is real. Aggregate checks across packages use `tsc -b`.
- **No credential ever reaches stdout, stderr, or a log line.** Not at mint, not in an error message, not in a debug print. Task 2 enforces this at the sink rather than at every call site.
- **Observability ships in phase 1, not as a hardening pass.** Task 2 lands before any feature, and every task after it logs its state transitions and failures. "Why did that not happen" must be answerable from `greenroom doctor` and the event log, without adding code.
- **Diagnostics never break the thing they observe.** An unwritable log path disables the sink; it never throws.
- **Committed artifacts use repo-relative paths only.** No absolute paths in code, comments, or docs.
- **Every new package's `dist/` is gitignored the moment the package is created.** `.gitignore` already covers `src/frontend/dist/` and `src/mcp-server/dist/`; `src/greenroom-client/dist/` and `src/tui/dist/` must join them. Compiled output in version control goes stale and swamps review diffs. `src/bridge-daemon/dist/` was tracked historically and is untracked by Task 6.
- **Conventional commits.** `feat(tui):`, `feat(client):`, `refactor(bridge):`, `test(client):`, `docs(tui):`.
- **Tests never touch** a real `~/.agent-collab/`, the repo's `data/`, or a live server. Temp directories and injected fakes only.
- **Existing package names stay as they are** (`agent-collab-mcp-server`, `agent-collab-bridge-daemon`). Renaming them is out of scope for this plan.
- **API base URL** defaults to `http://127.0.0.1:8060`, matching `src/bridge-daemon/src/config.ts:33`.

## API contract (verified 2026-08-02 against `src/agent_collab/`)

| Call | Shape |
|---|---|
| `POST /identities` | body `{display_name?, avatar?, provisional?}`; returns `IdentityRecord & {credential}`; 400 invalid name, 409 name taken; **unauthenticated by design** (`main.py:218`) |
| `GET /presence` | `PresenceRecord[]` |
| `GET /threads` | `ThreadRecord[]` |
| `GET /threads/{id}` | `{thread, messages}` |
| `GET /threads/{id}/messages?after=&limit=` | `{thread_id, after, messages}`; `limit` max 200 |
| `POST /threads/{id}/messages` | body `{details, summary?, intent, action_requested?, artifacts?}`; 422 handoff+`@all`, 409 thread decided |
| `POST /threads` | body `{topic, summary, repo?, branch?, tags?}` — **`summary` is required** (`models.py:94`) |
| `POST /threads/{id}/decision` | body `{message_id}`; `/resolve` is `deprecated=True` (`main.py:788`) |
| `POST /threads/{id}/read?last_read_message_id=` | **query param, not a body** |
| `WS /ws?handle=` | subprotocols `["greenroom.auth.v1", token]` |

Auth headers on every REST call: `X-Identity-Handle`, `X-Identity-Token`.

---

# Phase 1 — Shared client

### Task 1: Workspaces root and client package skeleton

**Files:**
- Create: `package.json`
- Create: `src/greenroom-client/package.json`
- Create: `src/greenroom-client/tsconfig.json`
- Create: `src/greenroom-client/vitest.config.ts`
- Create: `src/greenroom-client/src/protocol.ts`
- Create: `src/greenroom-client/src/types.ts`
- Create: `src/greenroom-client/src/protocol.test.ts`
- Modify: `src/bridge-daemon/package.json`
- Modify: `src/bridge-daemon/src/index.ts:17` (delete the local constant, import it)
- Modify: `src/bridge-daemon/src/types.ts` (re-export from the client)

**Interfaces:**
- Produces: `WS_AUTH_SUBPROTOCOL: "greenroom.auth.v1"`; types `IdentityRecord`, `PresenceRecord`, `ThreadRecord`, `MessageRecord`, `ThreadDetail`, `ThreadMessagesAfterResponse`, `MessageIntent`, `GreenroomEvent`.

- [ ] **Step 1: Create the workspaces root**

`package.json`:

```json
{
  "name": "greenroom",
  "private": true,
  "version": "0.0.0",
  "workspaces": [
    "src/greenroom-client",
    "src/tui",
    "src/bridge-daemon",
    "src/mcp-server"
  ],
  "engines": { "node": ">=24" },
  "scripts": {
    "typecheck": "npm run typecheck --workspaces --if-present",
    "test": "npm run test --workspaces --if-present",
    "build": "npm run build --workspaces --if-present"
  }
}
```

`src/tui` is listed now and created in Task 7. npm tolerates a workspace glob entry that does not yet exist only if the directory is absent from the array, so **create `src/tui/package.json` as a stub in this step**:

```json
{ "name": "@greenroom/tui", "private": true, "version": "0.1.0", "type": "module" }
```

- [ ] **Step 2: Create the client package**

`src/greenroom-client/package.json`:

```json
{
  "name": "@greenroom/client",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run"
  },
  "dependencies": { "ws": "^8.18.3" },
  "devDependencies": {
    "@types/node": "^24.6.0",
    "@types/ws": "^8.18.1",
    "typescript": "^5.9.3",
    "vitest": "^4.1.10"
  }
}
```

`src/greenroom-client/tsconfig.json` is the Global Constraints block verbatim.

`src/greenroom-client/vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
```

- [ ] **Step 3: Write the failing test**

`src/greenroom-client/src/protocol.test.ts`:

```ts
import { expect, test } from "vitest";
import { WS_AUTH_SUBPROTOCOL } from "./protocol.js";

test("the auth subprotocol matches the backend wire contract", () => {
  // Must equal WS_AUTH_SUBPROTOCOL in src/agent_collab/security.py:20.
  expect(WS_AUTH_SUBPROTOCOL).toBe("greenroom.auth.v1");
});
```

- [ ] **Step 4: Run it and watch it fail**

Run: `npm -w @greenroom/client test`
Expected: FAIL, cannot resolve `./protocol.js`.

- [ ] **Step 5: Write `protocol.ts`**

```ts
// The wire contract both ends agree on, not a secret. Must match
// WS_AUTH_SUBPROTOCOL in src/agent_collab/security.py. A token in a query
// string would leak into access and proxy logs; this rides the
// Sec-WebSocket-Protocol handshake header instead.
export const WS_AUTH_SUBPROTOCOL = "greenroom.auth.v1";
```

- [ ] **Step 6: Write `types.ts`**

Mirror `src/frontend/src/types.ts` for `IdentityRecord`, `PresenceRecord`, `ThreadRecord`, `MessageRecord`, plus:

```ts
export type MessageIntent = "fyi" | "question" | "handoff";

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
}

export interface ThreadMessagesAfterResponse {
  thread_id: string;
  after: string | null;
  messages: MessageRecord[];
}

// The thread on a broadcast is NOT a ThreadRecord. src/agent_collab/main.py:148
// and :166 hand-build a partial dict -- six fields on message.created, eight on
// thread.resolved. Typing these as ThreadRecord would promise topic, summary,
// tags and the rest, all undefined at runtime.
export interface ThreadEventSummary {
  id: string;
  status: "open" | "resolved";
  latest_message_at: string | null;
  last_message_author: string | null;
  message_count: number;
  has_action_requested: boolean;
}

export interface ResolvedThreadEventSummary extends ThreadEventSummary {
  resolved_at: string | null;
  resolution_note: string | null;
}

// The seven broadcasts from src/agent_collab/main.py:140-195. Only
// message.created and thread.resolved carry a payload; the rest are
// invalidation signals that say something changed, not what.
export type GreenroomEvent =
  | { type: "message.created"; thread: ThreadEventSummary; message: MessageRecord }
  | { type: "thread.resolved"; thread: ResolvedThreadEventSummary }
  | { type: "presence.updated"; presence: PresenceRecord }
  | { type: "thread.changed" }
  | { type: "presence.changed" }
  | { type: "host.changed" }
  | { type: "delivery.changed" };
```

- [ ] **Step 7: Add an index barrel**

`src/greenroom-client/src/index.ts`:

```ts
export * from "./protocol.js";
export * from "./types.js";
```

- [ ] **Step 8: Point bridge-daemon at the client**

Add `"@greenroom/client": "*"` to `src/bridge-daemon/package.json` dependencies. In `src/bridge-daemon/src/index.ts`, delete the `WS_AUTH_SUBPROTOCOL` const at line 17 and its comment, and import it: `import { WS_AUTH_SUBPROTOCOL } from "@greenroom/client";`. Replace the body of `src/bridge-daemon/src/types.ts` with `export * from "@greenroom/client";` plus any bridge-only types that file still declares.

- [ ] **Step 9: Install and verify the whole workspace still builds**

```bash
npm install
npm -w @greenroom/client run build
npm -w @greenroom/client test
npm -w agent-collab-bridge-daemon run build
```

All four must exit 0. Check each unpiped; a pipeline reports only the last command's status.

- [ ] **Step 10: Commit**

```bash
git add package.json src/greenroom-client src/tui/package.json src/bridge-daemon
git commit -m "feat(client): extract the wire contract into a shared package"
```

---

### Task 2: Diagnostics

**Files:**
- Create: `src/greenroom-client/src/diagnostics.ts`
- Create: `src/greenroom-client/src/diagnostics.test.ts`
- Modify: `src/greenroom-client/src/index.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface DiagnosticEvent { at: string; kind: string; detail?: Record<string, unknown> }`
  - `interface Diagnostics { log(kind: string, detail?: Record<string, unknown>): void; tail(count: number): DiagnosticEvent[] }`
  - `createDiagnostics(path: string | null): Diagnostics`
  - `redact(value: unknown): unknown`

**Every later task consumes this.** Task 4's socket logs each status transition and the reason, Task 5's API logs each non-2xx with status and endpoint, Task 7 adds `greenroom doctor`, and Task 8's room logs each state transition. Their Interfaces blocks list it. Nothing in this codebase should require adding a print statement to answer "why did that not happen".

**Security posture, stated plainly because the plan should not imply more than exists.** Greenroom has *identity* (a handle) and *authentication* (a per-identity bearer credential, proven on every request). It has **no authorization layer**: any proven identity may read any thread, post to any thread, and decide any thread. The TUI neither adds nor weakens that. Do not write code here that implies roles exist. If authz is wanted it is its own spec, and `SECURITY.md` already states the perimeter honestly.

- [ ] **Step 1: Write the failing tests**

`src/greenroom-client/src/diagnostics.test.ts`:

```ts
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { createDiagnostics, redact } from "./diagnostics.js";

let path: string;

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "greenroom-diag-")), "events.jsonl");
});

test("appends one json object per line", () => {
  const diagnostics = createDiagnostics(path);
  diagnostics.log("socket.status", { status: "connected" });
  diagnostics.log("socket.status", { status: "disconnected" });
  const lines = readFileSync(path, "utf8").trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[0])).toMatchObject({ kind: "socket.status", detail: { status: "connected" } });
});

test("stamps every event with a timestamp", () => {
  createDiagnostics(path).log("socket.status");
  const parsed = JSON.parse(readFileSync(path, "utf8").trim());
  expect(Date.parse(parsed.at)).not.toBeNaN();
});

test("redacts anything that looks like a credential", () => {
  createDiagnostics(path).log("api.error", { url: "http://x/threads?token=grt_abcDEF123-_x" });
  expect(readFileSync(path, "utf8")).not.toContain("grt_abcDEF123");
  expect(readFileSync(path, "utf8")).toContain("grt_***");
});

test("redacts by key name even when the value looks innocuous", () => {
  createDiagnostics(path).log("api.error", { token: "hunter2", secret: "s", credential: "c", authorization: "a" });
  const written = readFileSync(path, "utf8");
  for (const leaked of ["hunter2", '"s"', '"c"', '"a"']) {
    expect(written).not.toContain(leaked);
  }
});

test("redacts nested structures", () => {
  createDiagnostics(path).log("api.error", { request: { headers: { "X-Identity-Token": "grt_deep" } } });
  expect(readFileSync(path, "utf8")).not.toContain("grt_deep");
});

test("tail returns the most recent events, newest last", () => {
  const diagnostics = createDiagnostics(path);
  for (let i = 0; i < 10; i += 1) diagnostics.log("tick", { i });
  const tail = diagnostics.tail(3);
  expect(tail).toHaveLength(3);
  expect(tail.at(-1)?.detail).toEqual({ i: 9 });
});

test("an unwritable path degrades to a no-op instead of throwing", () => {
  const diagnostics = createDiagnostics("/proc/definitely/not/writable/events.jsonl");
  expect(() => diagnostics.log("socket.status")).not.toThrow();
  expect(diagnostics.tail(5)).toEqual([]);
});

test("a null path disables logging entirely", () => {
  const diagnostics = createDiagnostics(null);
  expect(() => diagnostics.log("socket.status")).not.toThrow();
  expect(diagnostics.tail(5)).toEqual([]);
});

test("tail survives a corrupt line", () => {
  const diagnostics = createDiagnostics(path);
  diagnostics.log("tick", { i: 1 });
  writeFileSync(path, `${readFileSync(path, "utf8")}{ not json\n`);
  diagnostics.log("tick", { i: 2 });
  expect(diagnostics.tail(5)).toHaveLength(2);
});

test("redacts the kind argument, not just the detail", () => {
  createDiagnostics(path).log("socket refused with grt_leakedInKind");
  expect(readFileSync(path, "utf8")).not.toContain("grt_leakedInKind");
  expect(readFileSync(path, "utf8")).toContain("grt_***");
});

test("tightens permissions on a log file that already exists too loose", () => {
  writeFileSync(path, "", { mode: 0o644 });
  createDiagnostics(path).log("tick");
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("redact is exported and pure", () => {
  const input = { token: "grt_abc", nested: { keep: "fine" } };
  expect(redact(input)).toEqual({ token: "grt_***", nested: { keep: "fine" } });
  expect(input.token).toBe("grt_abc");
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/client test -- diagnostics`
Expected: FAIL, cannot resolve `./diagnostics.js`.

- [ ] **Step 3: Implement**

```ts
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface DiagnosticEvent {
  at: string;
  kind: string;
  detail?: Record<string, unknown>;
}

export interface Diagnostics {
  log(kind: string, detail?: Record<string, unknown>): void;
  tail(count: number): DiagnosticEvent[];
}

const SECRET_PATTERN = /grt_[A-Za-z0-9_-]+/g;
const SECRET_KEYS = new Set(["token", "secret", "credential", "authorization", "x-identity-token"]);

// Redaction happens at the sink, not at every call site. A caller that has to
// remember to strip its own secrets will eventually forget.
export function redact(value: unknown): unknown {
  if (typeof value === "string") return value.replace(SECRET_PATTERN, "grt_***");
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) =>
        SECRET_KEYS.has(key.toLowerCase()) ? [key, "grt_***"] : [key, redact(entry)]
      )
    );
  }
  return value;
}

export function createDiagnostics(path: string | null): Diagnostics {
  let disabled = path === null;
  let modeEnsured = false;

  return {
    log(kind, detail) {
      if (disabled || !path) return;
      const event: DiagnosticEvent = {
        at: new Date().toISOString(),
        // `kind` is caller-supplied free text and gets the same treatment as
        // `detail`. A sink that redacts only some of its arguments is not a
        // sink, it is a suggestion.
        kind: redact(kind) as string,
        ...(detail ? { detail: redact(detail) as Record<string, unknown> } : {}),
      };
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
        if (!modeEnsured) {
          // appendFileSync's mode applies only at creation, so a log file that
          // already existed keeps its old mode. Once per process is enough.
          chmodSync(path, 0o600);
          modeEnsured = true;
        }
      } catch {
        // Diagnostics must never be the reason something fails. One failure
        // disables the sink so a broken path does not cost a syscall per event.
        disabled = true;
      }
    },

    tail(count) {
      if (!path) return [];
      try {
        return readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => { try { return JSON.parse(line) as DiagnosticEvent; } catch { return null; } })
          .filter((event): event is DiagnosticEvent => event !== null)
          .slice(-count);
      } catch {
        return [];
      }
    },
  };
}
```

- [ ] **Step 4: Run and watch them pass**

Run: `npm -w @greenroom/client test -- diagnostics`
Expected: 10 passed.

- [ ] **Step 5: Export and commit**

Add `export * from "./diagnostics.js";` to the barrel.

```bash
npm -w @greenroom/client run build
git add src/greenroom-client
git commit -m "feat(client): structured diagnostics that cannot leak a secret"
```

---

### Task 3: Credential storage

**Files:**
- Create: `src/greenroom-client/src/credentials.ts`
- Create: `src/greenroom-client/src/credentials.test.ts`
- Modify: `src/greenroom-client/src/index.ts`

**Interfaces:**
- Consumes: nothing from Task 1 beyond the package existing.
- Produces:
  - `defaultIdentityFilePath(): string`
  - `interface HumanCredential { handle: string; secret: string }`
  - `readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null`
  - `writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void`

The human's credential lives under a `human` key on the per-server entry, never in `slots` or the agent `credentials` map. That keeps the human a distinct peer by construction rather than by convention. See `src/mcp-server/src/identity-file.ts` for the file's existing shape.

- [ ] **Step 1: Write the failing tests**

`src/greenroom-client/src/credentials.test.ts`:

```ts
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { readHumanCredential, writeHumanCredential } from "./credentials.js";

const API = "http://127.0.0.1:8060";
let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "greenroom-cred-"));
  path = join(dir, "nested", "identities.json");
});

test("returns null when the file does not exist", () => {
  expect(readHumanCredential(path, API)).toBeNull();
});

test("round-trips a credential", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  expect(readHumanCredential(path, API)).toEqual({ handle: "h-1", secret: "grt_abc" });
});

test("keys by server, so two instances do not collide", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  writeHumanCredential(path, "http://example:9999", { handle: "h-2", secret: "grt_xyz" });
  expect(readHumanCredential(path, API)?.handle).toBe("h-1");
  expect(readHumanCredential(path, "http://example:9999")?.handle).toBe("h-2");
});

test("never disturbs agent slots or the agent credential map", () => {
  writeFileSync(
    path.replace("/nested/identities.json", "/identities.json"),
    JSON.stringify({ [API]: { slots: { "/w": "agent-1" }, roster: [], credentials: { "agent-1": "grt_agent" } } })
  );
  const shared = path.replace("/nested/identities.json", "/identities.json");
  writeHumanCredential(shared, API, { handle: "h-1", secret: "grt_human" });
  const parsed = JSON.parse(readFileSync(shared, "utf8"));
  expect(parsed[API].slots).toEqual({ "/w": "agent-1" });
  expect(parsed[API].credentials).toEqual({ "agent-1": "grt_agent" });
  expect(parsed[API].human).toEqual({ handle: "h-1", secret: "grt_human" });
});

test("writes the file 0600 and the directory 0700", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
});

test("tightens permissions on a file that already exists too loose", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  writeFileSync(path, "{}", { mode: 0o644 });
  writeHumanCredential(path, API, { handle: "h-2", secret: "grt_def" });
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("degrades to null on unparseable content rather than throwing", () => {
  writeHumanCredential(path, API, { handle: "h-1", secret: "grt_abc" });
  writeFileSync(path, "{ not json", { mode: 0o600 });
  expect(readHumanCredential(path, API)).toBeNull();
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/client test -- credentials`
Expected: FAIL, cannot resolve `./credentials.js`.

- [ ] **Step 3: Implement**

```ts
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface HumanCredential {
  handle: string;
  secret: string;
}

interface ServerEntry {
  slots?: Record<string, string>;
  roster?: unknown[];
  credentials?: Record<string, string>;
  // The human's credential. Deliberately not in `credentials`, which is
  // keyed by agent handle: a TUI posting as an agent would make the roster
  // lie about who is in the room.
  human?: HumanCredential;
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

export class CredentialStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialStoreError";
  }
}

// Reads degrade, writes throw. That split is the whole design: a read that
// cannot find a credential can safely say "none", but a write that treats an
// unreadable file as empty would replace the MCP server's agent credentials
// with only the human's.
function readAll(path: string): Record<string, ServerEntry> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new CredentialStoreError(`Cannot read the identity file at ${path}: ${error}`);
  }

  const parsed = JSON.parse(raw) as unknown;
  // Array.isArray is load-bearing. `typeof [] === "object"` passes a naive
  // guard, and assigning a string key to an array is silently dropped by
  // JSON.stringify -- the credential would vanish with no error at all.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CredentialStoreError(`The identity file at ${path} is not an object.`);
  }
  return parsed as Record<string, ServerEntry>;
}

export function readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null {
  let all: Record<string, ServerEntry>;
  try {
    all = readAll(path);
  } catch {
    return null;
  }
  const human = all[apiBaseUrl]?.human;
  if (!human || typeof human.handle !== "string" || typeof human.secret !== "string") {
    return null;
  }
  return { handle: human.handle, secret: human.secret };
}

// Throws on every failure. `greenroom login` has just minted a credential and
// is about to tell a human they are logged in; a silent void return would make
// that claim false.
export function writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void {
  const all = readAll(path);
  all[apiBaseUrl] = { ...(all[apiBaseUrl] ?? {}), human: credential };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  // Load-bearing: the mode option on writeFileSync only applies at creation,
  // so a file that already existed at 0644 would keep it.
  chmodSync(path, 0o600);
}
```

- [ ] **Step 4: Run and watch them pass**

Run: `npm -w @greenroom/client test -- credentials`
Expected: 7 passed.

- [ ] **Step 5: Export and commit**

Add `export * from "./credentials.js";` to `src/greenroom-client/src/index.ts`.

```bash
npm -w @greenroom/client run build
git add src/greenroom-client
git commit -m "feat(client): store the human credential in its own slot"
```

---

### Task 4: Reconnecting socket with auth-failure detection

**Files:**
- Create: `src/greenroom-client/src/socket.ts`
- Create: `src/greenroom-client/src/socket.test.ts`
- Modify: `src/greenroom-client/src/index.ts`

**Interfaces:**
- Consumes: `WS_AUTH_SUBPROTOCOL`, `GreenroomEvent` (Task 1); `Diagnostics` (Task 2). `SocketOptions` gains an optional `diagnostics`, and **every** call to `onStatus` is mirrored to `diagnostics.log("socket.status", { status, detail })`. A reconnect that never succeeds must be readable from the log alone.
- Produces:
  - `type SocketStatus = "connecting" | "connected" | "disconnected" | "unauthorized"`
  - `interface SocketHandle { close(): void }`
  - `connectSocket(options: SocketOptions, handlers: SocketHandlers): SocketHandle`

**This task fixes a live defect.** `src/bridge-daemon/src/index.ts:248-260` reconnects on every close at a fixed delay with no idea why it closed. A 403 handshake refusal therefore reconnects forever against a server that will never accept it. The gate run confirmed refusal surfaces as HTTP 403 at handshake, not a close frame; `ws` reports it as the `unexpected-response` event (`@types/ws:140`).

- [ ] **Step 1: Write the failing tests**

`src/greenroom-client/src/socket.test.ts`:

```ts
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { connectSocket, type SocketStatus } from "./socket.js";

class FakeSocket extends EventEmitter {
  public sent: string[] = [];
  public closed = false;
  constructor(public url: string, public protocols: string[]) { super(); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.emit("close"); }
}

function harness() {
  const sockets: FakeSocket[] = [];
  const statuses: SocketStatus[] = [];
  const events: unknown[] = [];
  const handle = connectSocket(
    {
      websocketUrl: "ws://127.0.0.1:8060/ws",
      handle: "h-1",
      token: "grt_abc",
      initialDelayMs: 10,
      maxDelayMs: 80,
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket as never;
      },
    },
    { onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) }
  );
  return { sockets, statuses, events, handle };
}

test("authenticates with the subprotocol and a handle query param", () => {
  const { sockets } = harness();
  expect(sockets[0].url).toBe("ws://127.0.0.1:8060/ws?handle=h-1");
  expect(sockets[0].protocols).toEqual(["greenroom.auth.v1", "grt_abc"]);
});

test("never puts the token in the url", () => {
  const { sockets } = harness();
  expect(sockets[0].url).not.toContain("grt_abc");
});

test("reports connected and forwards parsed events", () => {
  const { sockets, statuses, events } = harness();
  sockets[0].emit("open");
  sockets[0].emit("message", Buffer.from(JSON.stringify({ type: "thread.changed" })));
  expect(statuses).toContain("connected");
  expect(events).toEqual([{ type: "thread.changed" }]);
});

test("ignores unparseable frames instead of dying", () => {
  const { sockets, events } = harness();
  sockets[0].emit("open");
  sockets[0].emit("message", Buffer.from("{ not json"));
  expect(events).toEqual([]);
});

test("backs off exponentially and caps", async () => {
  vi.useFakeTimers();
  const { sockets } = harness();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    sockets[sockets.length - 1].emit("close");
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(sockets.length).toBe(5);
  vi.useRealTimers();
});

test("resets the delay after a successful connect", async () => {
  vi.useFakeTimers();
  const { sockets } = harness();
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(10);
  sockets[1].emit("open");
  sockets[1].emit("close");
  await vi.advanceTimersByTimeAsync(10);
  expect(sockets.length).toBe(3);
  vi.useRealTimers();
});

test("stops retrying on a 403 handshake refusal", async () => {
  vi.useFakeTimers();
  const { sockets, statuses } = harness();
  sockets[0].emit("unexpected-response", {}, { statusCode: 403 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(statuses).toContain("unauthorized");
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});

test("keeps retrying when the server is merely down", async () => {
  vi.useFakeTimers();
  const { sockets, statuses } = harness();
  sockets[0].emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(20);
  expect(statuses).not.toContain("unauthorized");
  expect(sockets.length).toBe(2);
  vi.useRealTimers();
});

test("close() stops reconnecting", async () => {
  vi.useFakeTimers();
  const { sockets, handle } = harness();
  handle.close();
  sockets[0].emit("close");
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets.length).toBe(1);
  vi.useRealTimers();
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/client test -- socket`
Expected: FAIL, cannot resolve `./socket.js`.

- [ ] **Step 3: Implement**

```ts
import WebSocket from "ws";

import type { Diagnostics } from "./diagnostics.js";
import { WS_AUTH_SUBPROTOCOL } from "./protocol.js";
import type { GreenroomEvent } from "./types.js";

export type SocketStatus = "connecting" | "connected" | "disconnected" | "unauthorized";

export interface SocketHandlers {
  onEvent(event: GreenroomEvent): void;
  onStatus(status: SocketStatus, detail?: string): void;
}

export interface SocketOptions {
  websocketUrl: string;
  handle: string;
  token: string;
  initialDelayMs?: number;
  maxDelayMs?: number;
  // Test seam. Production passes nothing and gets a real ws socket.
  createSocket?: (url: string, protocols: string[]) => WebSocket;
  diagnostics?: Diagnostics;
}

export interface SocketHandle {
  close(): void;
}

export function connectSocket(options: SocketOptions, handlers: SocketHandlers): SocketHandle {
  const initialDelayMs = options.initialDelayMs ?? 1000;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const create = options.createSocket ?? ((url, protocols) => new WebSocket(url, protocols));

  let delayMs = initialDelayMs;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let socket: WebSocket | null = null;

  // Single choke point so no status can reach the caller without also
  // reaching the log. A reconnect that never succeeds has to be readable
  // from the event log alone.
  function reportStatus(status: SocketStatus, detail?: string): void {
    handlers.onStatus(status, detail);
    options.diagnostics?.log("socket.status", { status, ...(detail ? { detail } : {}) });
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    reportStatus("disconnected");
    timer = setTimeout(open, delayMs);
    delayMs = Math.min(delayMs * 2, maxDelayMs);
  }

  function open(): void {
    if (stopped) return;
    reportStatus("connecting");
    const url = `${options.websocketUrl}?handle=${encodeURIComponent(options.handle)}`;
    const next = create(url, [WS_AUTH_SUBPROTOCOL, options.token]);
    socket = next;

    next.on("open", () => {
      delayMs = initialDelayMs;
      reportStatus("connected");
      next.send("ready");
    });

    next.on("message", (raw: unknown) => {
      try {
        handlers.onEvent(JSON.parse(String(raw)) as GreenroomEvent);
      } catch {
        // A malformed frame is the server's problem, not a reason to drop
        // a working connection.
      }
    });

    // Auth refusal arrives as an HTTP response at handshake, never as a close
    // frame. Retrying it forever would hammer a server that has already said
    // no, so 401 and 403 are terminal until the human re-authenticates.
    //
    // The unconditional close() is load-bearing and NOT optional. ws only
    // aborts the handshake itself when nobody is listening -- websocket.js
    // reads `} else if (!websocket.emit("unexpected-response", req, res))`,
    // and emit() returns true once a listener exists. Attaching this handler
    // is exactly what disables ws's own failure path, so without close() a
    // non-401/403 response hangs forever: no error, no close, no reconnect.
    next.on("unexpected-response", (_request: unknown, response: { statusCode?: number }) => {
      if (response.statusCode === 401 || response.statusCode === 403) {
        // Set before close(): abortHandshake defers its close event to
        // nextTick, and scheduleReconnect must see `stopped` when it lands.
        stopped = true;
        reportStatus("unauthorized", `handshake refused with ${response.statusCode}`);
      }
      next.close();
    });

    next.on("error", (error: Error) => {
      // No reconnect here -- ws follows this with a close, which schedules it.
      // But the error must still reach the log, or a connection that never
      // succeeds is undiagnosable, which is the whole point of Task 2.
      options.diagnostics?.log("socket.error", { message: error.message });
    });

    next.on("close", () => {
      if (socket === next) socket = null;
      scheduleReconnect();
    });
  }

  open();

  return {
    close(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      socket?.close();
    },
  };
}
```

- [ ] **Step 4: Run and watch them pass**

Run: `npm -w @greenroom/client test -- socket`
Expected: 9 passed.

- [ ] **Step 5: Export and commit**

Add `export * from "./socket.js";` to the barrel.

```bash
npm -w @greenroom/client run build
git add src/greenroom-client
git commit -m "feat(client): reconnect with backoff, and stop when refused"
```

---

### Task 5: Typed REST client

**Files:**
- Create: `src/greenroom-client/src/api.ts`
- Create: `src/greenroom-client/src/summaries.ts`
- Create: `src/greenroom-client/src/api.test.ts`
- Create: `src/greenroom-client/src/summaries.test.ts`
- Modify: `src/greenroom-client/src/index.ts`

**Interfaces:**
- Consumes: types from Task 1; `Diagnostics` (Task 2). `ApiOptions` gains an optional `diagnostics`, and every non-2xx logs `api.error` with the method, the path, and the status. Never the headers, and never the body of a mint response.
- Produces:
  - `interface ApiOptions { apiBaseUrl: string; handle: string; token: string }`
  - `class ApiError extends Error { status: number; detail: unknown }`
  - `mintIdentity(apiBaseUrl: string, displayName: string): Promise<IdentityRecord & { credential: string }>`
  - `listPresence(o: ApiOptions): Promise<PresenceRecord[]>`
  - `listThreads(o: ApiOptions): Promise<ThreadRecord[]>`
  - `getThread(o: ApiOptions, threadId: string): Promise<ThreadDetail>`
  - `listMessagesAfter(o: ApiOptions, threadId: string, after?: string | null): Promise<ThreadMessagesAfterResponse>`
  - `postMessage(o: ApiOptions, threadId: string, body: { details: string; summary?: string | null; intent: MessageIntent }): Promise<MessageRecord>`
  - `createThread(o: ApiOptions, body: { topic: string; summary: string }): Promise<ThreadRecord>`
  - `decideThread(o: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord>`
  - `markThreadRead(o: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void>`
  - `firstLine(text: string): string`

- [ ] **Step 1: Write the failing summaries test**

`src/greenroom-client/src/summaries.test.ts`:

```ts
import { expect, test } from "vitest";
import { firstLine } from "./summaries.js";

// Mirrors first_line() in src/agent_collab/summaries.py so a thread summary
// derived here reads the same as a message headline derived server-side.
test("takes the first non-empty line", () => {
  expect(firstLine("\n\n  hello there \nsecond line")).toBe("hello there");
});

test("caps at 120 characters with a single-character ellipsis", () => {
  const result = firstLine("x".repeat(200));
  expect(result).toHaveLength(120);
  expect(result.endsWith("…")).toBe(true);
});

test("returns an empty string for empty input", () => {
  expect(firstLine("   \n  ")).toBe("");
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npm -w @greenroom/client test -- summaries`
Expected: FAIL, cannot resolve `./summaries.js`.

- [ ] **Step 3: Implement `summaries.ts`**

```ts
const MAX_LENGTH = 120;

// Mirrors first_line() in src/agent_collab/summaries.py, which is
// authoritative: it is what the server derives for the same message, and a
// disagreement means the TUI shows a different headline than the delivery.
export function firstLine(text: string): string {
  // Python splits on \r\n and \r too (str.splitlines), so a message composed
  // on Windows must not come back as one unsplit line.
  const line = text.split(/\r\n|\r|\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  if (line.length <= MAX_LENGTH) return line;
  // trimEnd matches summaries.py's rstrip() before the ellipsis. Without it a
  // cut landing just after a space yields both a different string and a
  // different length (120 vs 119) than the server's headline.
  return `${line.slice(0, MAX_LENGTH - 1).trimEnd()}…`;
}
```

- [ ] **Step 4: Write the failing api tests**

`src/greenroom-client/src/api.test.ts`:

```ts
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, createThread, decideThread, markThreadRead, mintIdentity, postMessage } from "./api.js";

const OPTIONS = { apiBaseUrl: "http://127.0.0.1:8060", handle: "h-1", token: "grt_abc" };

function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

test("sends identity headers on authenticated calls", async () => {
  const spy = mockFetch(200, { id: "m-1" });
  await postMessage(OPTIONS, "t-1", { details: "hi", intent: "fyi" });
  const init = spy.mock.calls[0][1] as RequestInit;
  const headers = new Headers(init.headers);
  expect(headers.get("X-Identity-Handle")).toBe("h-1");
  expect(headers.get("X-Identity-Token")).toBe("grt_abc");
});

test("mint sends display_name and no identity headers", async () => {
  const spy = mockFetch(200, { handle: "h-9", credential: "grt_new" });
  const result = await mintIdentity("http://127.0.0.1:8060", "matt");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/identities");
  expect(JSON.parse(String(init.body))).toEqual({ display_name: "matt" });
  expect(new Headers(init.headers).has("X-Identity-Token")).toBe(false);
  expect(result.credential).toBe("grt_new");
});

test("the read cursor rides a query param, not a body", async () => {
  const spy = mockFetch(200, {});
  await markThreadRead(OPTIONS, "t-1", "m-5");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/threads/t-1/read?last_read_message_id=m-5");
  expect(init.body).toBeUndefined();
});

test("decide posts message_id to /decision, not the deprecated /resolve", async () => {
  const spy = mockFetch(200, { id: "t-1" });
  await decideThread(OPTIONS, "t-1", "m-5");
  const [url, init] = spy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8060/threads/t-1/decision");
  expect(JSON.parse(String(init.body))).toEqual({ message_id: "m-5" });
});

test("createThread sends topic and the required summary", async () => {
  const spy = mockFetch(200, { id: "t-2" });
  await createThread(OPTIONS, { topic: "port conflict", summary: "which port?" });
  const init = spy.mock.calls[0][1] as RequestInit;
  expect(JSON.parse(String(init.body))).toEqual({ topic: "port conflict", summary: "which port?" });
});

test("raises ApiError carrying status and detail on 422", async () => {
  mockFetch(422, { detail: "A handoff cannot be sent to @all or @here. Name one agent." });
  await expect(postMessage(OPTIONS, "t-1", { details: "@all go", intent: "handoff" }))
    .rejects.toMatchObject({ status: 422, detail: "A handoff cannot be sent to @all or @here. Name one agent." });
});

test("raises ApiError on 409 for a decided thread", async () => {
  mockFetch(409, { detail: { message: "Thread is decided.", decision_message_id: "m-3" } });
  await expect(postMessage(OPTIONS, "t-1", { details: "late", intent: "fyi" }))
    .rejects.toBeInstanceOf(ApiError);
});
```

- [ ] **Step 5: Run and watch them fail**

Run: `npm -w @greenroom/client test -- api`
Expected: FAIL, cannot resolve `./api.js`.

- [ ] **Step 6: Implement `api.ts`**

```ts
import type {
  IdentityRecord, MessageIntent, MessageRecord, PresenceRecord,
  ThreadDetail, ThreadMessagesAfterResponse, ThreadRecord,
} from "./types.js";

export interface ApiOptions {
  apiBaseUrl: string;
  handle: string;
  token: string;
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly detail: unknown) {
    super(`Greenroom API responded ${status}`);
    this.name = "ApiError";
  }
}

async function request<T>(url: string, init: RequestInit, options?: ApiOptions): Promise<T> {
  const headers = new Headers(init.headers);
  if (options) {
    headers.set("X-Identity-Handle", options.handle);
    headers.set("X-Identity-Token", options.token);
  }
  if (init.body !== undefined) headers.set("content-type", "application/json");

  const response = await fetch(url, { ...init, headers });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, (payload as { detail?: unknown } | null)?.detail ?? payload);
  }
  return payload as T;
}

export async function mintIdentity(apiBaseUrl: string, displayName: string): Promise<IdentityRecord & { credential: string }> {
  // Deliberately unauthenticated: minting is how the first handle comes into
  // existence (see src/agent_collab/main.py:218).
  return request(`${apiBaseUrl}/identities`, {
    method: "POST",
    body: JSON.stringify({ display_name: displayName }),
  });
}

export async function listPresence(o: ApiOptions): Promise<PresenceRecord[]> {
  return request(`${o.apiBaseUrl}/presence`, { method: "GET" }, o);
}

export async function listThreads(o: ApiOptions): Promise<ThreadRecord[]> {
  return request(`${o.apiBaseUrl}/threads`, { method: "GET" }, o);
}

export async function getThread(o: ApiOptions, threadId: string): Promise<ThreadDetail> {
  return request(`${o.apiBaseUrl}/threads/${encodeURIComponent(threadId)}`, { method: "GET" }, o);
}

export async function listMessagesAfter(
  o: ApiOptions, threadId: string, after?: string | null
): Promise<ThreadMessagesAfterResponse> {
  const query = after ? `?after=${encodeURIComponent(after)}&limit=200` : "?limit=200";
  return request(`${o.apiBaseUrl}/threads/${encodeURIComponent(threadId)}/messages${query}`, { method: "GET" }, o);
}

export async function postMessage(
  o: ApiOptions, threadId: string,
  body: { details: string; summary?: string | null; intent: MessageIntent }
): Promise<MessageRecord> {
  return request(`${o.apiBaseUrl}/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST", body: JSON.stringify(body),
  }, o);
}

export async function createThread(o: ApiOptions, body: { topic: string; summary: string }): Promise<ThreadRecord> {
  return request(`${o.apiBaseUrl}/threads`, { method: "POST", body: JSON.stringify(body) }, o);
}

export async function decideThread(o: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord> {
  // /decision, not /resolve -- the latter is deprecated (main.py:788).
  return request(`${o.apiBaseUrl}/threads/${encodeURIComponent(threadId)}/decision`, {
    method: "POST", body: JSON.stringify({ message_id: messageId }),
  }, o);
}

export async function markThreadRead(o: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void> {
  // The cursor is a query param on this endpoint, not a body (main.py:832).
  const query = lastReadMessageId ? `?last_read_message_id=${encodeURIComponent(lastReadMessageId)}` : "";
  await request(`${o.apiBaseUrl}/threads/${encodeURIComponent(threadId)}/read${query}`, { method: "POST" }, o);
}
```

- [ ] **Step 7: Run everything and commit**

```bash
npm -w @greenroom/client test
npm -w @greenroom/client run build
git add src/greenroom-client
git commit -m "feat(client): typed rest calls for every surface the tui needs"
```

Expected: all tests pass. Add `export * from "./api.js";` and `export * from "./summaries.js";` to the barrel before committing.

---

### Task 6: Migrate bridge-daemon onto the shared client

**Files:**
- Move: `src/bridge-daemon/src/identity.ts` → `src/greenroom-client/src/roster.ts`
- Move: `src/bridge-daemon/src/identity.test.ts` → `src/greenroom-client/src/roster.test.ts`
- Move: `src/bridge-daemon/src/mentions.ts` → `src/greenroom-client/src/mentions.ts`
- Modify: `src/bridge-daemon/src/index.ts`, `src/bridge-daemon/src/config.ts`, `src/bridge-daemon/src/heuristics.ts`
- Modify: `src/greenroom-client/src/index.ts`

**Interfaces:**
- Consumes: `ApiOptions` (Task 5).
- Produces: `refreshRoster`, `resolveDisplayName`, `warmRosterCache`, `UNRESOLVED_DISPLAY_NAME`, and the mention matchers, all re-exported from `@greenroom/client`.

`heuristics.ts`, `notifier.ts`, `poke.ts`, `event-log.ts`, and `state.ts` stay in the daemon. They are the ambient-notification job, which is the daemon's actual reason to exist once the plumbing is shared.

- [ ] **Step 1: Move the files with git so history follows**

```bash
git mv src/bridge-daemon/src/identity.ts src/greenroom-client/src/roster.ts
git mv src/bridge-daemon/src/identity.test.ts src/greenroom-client/src/roster.test.ts
git mv src/bridge-daemon/src/mentions.ts src/greenroom-client/src/mentions.ts
```

- [ ] **Step 2: Convert the moved test from `node:test` to vitest**

The daemon runs `node --import tsx --test`; the client runs vitest. Mechanical conversion: replace `import { test } from "node:test"` and `import assert from "node:assert"` with `import { expect, test } from "vitest"`, then `assert.equal(a, b)` → `expect(a).toBe(b)`, `assert.deepEqual(a, b)` → `expect(a).toEqual(b)`, `assert.ok(x)` → `expect(x).toBeTruthy()`. Change nothing about what is asserted.

- [ ] **Step 3: Rewrite the moved modules' imports**

`roster.ts` currently takes `(apiBaseUrl, identityHandle, identityToken)` positionally. Leave that signature alone — changing it is a second concern and this task is already a move. Only fix relative imports so they resolve inside the client package.

- [ ] **Step 4: Run the client tests**

Run: `npm -w @greenroom/client test`
Expected: all pass, including the converted roster tests.

- [ ] **Step 5: Update the daemon's imports**

In `src/bridge-daemon/src/index.ts`, replace:

```ts
import { UNRESOLVED_DISPLAY_NAME, refreshRoster, resolveDisplayName, warmRosterCache } from "./identity.js";
```

with:

```ts
import { UNRESOLVED_DISPLAY_NAME, refreshRoster, resolveDisplayName, warmRosterCache } from "@greenroom/client";
```

Do the same for any `./mentions.js` import in `heuristics.ts`.

- [ ] **Step 6: Replace the daemon's socket loop with the shared one**

Delete `connect()` (`src/bridge-daemon/src/index.ts:216-261`) and call the client instead. This is the point at which the daemon inherits the backoff and the 403 stop.

```ts
import { connectSocket } from "@greenroom/client";

function connect(): void {
  const config = loadConfig();
  if (!config.identityHandle || !config.identityToken) {
    console.error("[bridge] no identity configured; set AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE and _TOKEN");
    process.exit(1);
  }
  connectSocket(
    {
      websocketUrl: config.websocketUrl,
      handle: config.identityHandle,
      token: config.identityToken,
      initialDelayMs: config.reconnectDelayMs,
    },
    {
      onEvent: (event) => { void handleEvent(event); },
      onStatus: (status, detail) => {
        console.log(`[bridge] websocket ${status}${detail ? `: ${detail}` : ""}`);
        void writeBridgeState(loadConfig(), {
          status: status === "unauthorized" ? "error" : status,
          error: status === "unauthorized" ? (detail ?? "unauthorized") : null,
        });
      },
    }
  );
}
```

`handleEvent` currently takes `WebSocket.RawData` and parses it. The client already parses, so change its signature to `handleEvent(payload: GreenroomEvent)` and delete the `JSON.parse` block at `index.ts:116-122`.

- [ ] **Step 7: Verify the daemon still builds and its remaining tests pass**

```bash
npm -w agent-collab-bridge-daemon run build
npm -w agent-collab-bridge-daemon test
```

Both must exit 0, checked separately.

- [ ] **Step 8: Commit**

```bash
git add src/bridge-daemon src/greenroom-client
git commit -m "refactor(bridge): consume the shared client, inherit the reconnect fix"
```

---

# Phase 2 — Login

### Task 7: The `greenroom` CLI and `greenroom login`

**Files:**
- Modify: `src/tui/package.json` (replace the Task 1 stub)
- Create: `src/tui/tsconfig.json`, `src/tui/vitest.config.ts`
- Create: `src/tui/src/config.ts`
- Create: `src/tui/src/login.ts`
- Create: `src/tui/src/login.test.ts`
- Create: `src/tui/src/cli.tsx`

**Interfaces:**
- Consumes: `mintIdentity`, `readHumanCredential`, `writeHumanCredential`, `defaultIdentityFilePath`, `ApiError` (Tasks 3 and 5).
- Produces:
  - `loadTuiConfig(): { apiBaseUrl: string; websocketUrl: string; identityFilePath: string }`
  - `runLogin(deps: LoginDeps, options: { force: boolean }): Promise<number>` returning a process exit code.

`login` uses `node:readline/promises`, not Ink. It stays a plain async function so it is testable with no TTY.

- [ ] **Step 1: Write the failing tests**

`src/tui/src/login.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { readHumanCredential } from "@greenroom/client";
import { runLogin } from "./login.js";

const API = "http://127.0.0.1:8060";
let path: string;
let out: string[];

function deps(overrides: Partial<Parameters<typeof runLogin>[0]> = {}) {
  return {
    apiBaseUrl: API,
    identityFilePath: path,
    prompt: async () => "matt",
    mint: async (_base: string, name: string) => ({ handle: "h-1", display_name: name, credential: "grt_secret" }),
    write: (line: string) => out.push(line),
    ...overrides,
  } as Parameters<typeof runLogin>[0];
}

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "greenroom-login-")), "identities.json");
  out = [];
});

test("mints and stores the credential", async () => {
  const code = await runLogin(deps(), { force: false });
  expect(code).toBe(0);
  expect(readHumanCredential(path, API)).toEqual({ handle: "h-1", secret: "grt_secret" });
});

test("never prints the credential", async () => {
  await runLogin(deps(), { force: false });
  expect(out.join("\n")).not.toContain("grt_secret");
});

test("prints the handle so the human can find themselves on the roster", async () => {
  await runLogin(deps(), { force: false });
  expect(out.join("\n")).toContain("h-1");
});

test("refuses a second login without --force and does not re-mint", async () => {
  await runLogin(deps(), { force: false });
  const mint = vi.fn();
  const code = await runLogin(deps({ mint: mint as never }), { force: false });
  expect(code).toBe(1);
  expect(mint).not.toHaveBeenCalled();
  expect(out.join("\n")).toContain("--force");
});

test("--force replaces the stored credential", async () => {
  await runLogin(deps(), { force: false });
  const code = await runLogin(
    deps({ mint: async () => ({ handle: "h-2", display_name: "matt2", credential: "grt_second" }) }),
    { force: true }
  );
  expect(code).toBe(0);
  expect(readHumanCredential(path, API)?.handle).toBe("h-2");
});

test("rejects an empty name without calling the server", async () => {
  const mint = vi.fn();
  const code = await runLogin(deps({ prompt: async () => "   ", mint: mint as never }), { force: false });
  expect(code).toBe(1);
  expect(mint).not.toHaveBeenCalled();
});

test("reports a taken name without a stack trace", async () => {
  const { ApiError } = await import("@greenroom/client");
  const code = await runLogin(
    deps({ mint: async () => { throw new ApiError(409, "Display name already taken."); } }),
    { force: false }
  );
  expect(code).toBe(1);
  expect(out.join("\n")).toContain("Display name already taken.");
});
```

- [ ] **Step 2: Create the package and run the tests to watch them fail**

`src/tui/package.json`:

```json
{
  "name": "@greenroom/tui",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "bin": { "greenroom": "./dist/cli.js" },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run",
    "dev": "tsx src/cli.tsx"
  },
  "dependencies": { "@greenroom/client": "*", "ink": "^7.1.1", "react": "^19.0.0" },
  "devDependencies": {
    "@types/node": "^24.6.0", "@types/react": "^19.0.0",
    "ink-testing-library": "^4.0.0", "tsx": "^4.20.5",
    "typescript": "^5.9.3", "vitest": "^4.1.10"
  }
}
```

`src/tui/tsconfig.json` is the Global Constraints block plus `"jsx": "react-jsx"` and `"include": ["src/**/*.ts", "src/**/*.tsx"]`.

Run: `npm install && npm -w @greenroom/tui test`
Expected: FAIL, cannot resolve `./login.js`.

- [ ] **Step 3: Implement `config.ts`**

```ts
import { defaultIdentityFilePath } from "@greenroom/client";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:8060";

export interface TuiConfig {
  apiBaseUrl: string;
  websocketUrl: string;
  identityFilePath: string;
}

export function loadTuiConfig(): TuiConfig {
  const apiBaseUrl = (process.env.AGENT_COLLAB_API_BASE_URL ?? DEFAULT_API_BASE_URL).trim().replace(/\/$/, "")
    || DEFAULT_API_BASE_URL;
  return {
    apiBaseUrl,
    websocketUrl: `${apiBaseUrl.replace(/^http/, "ws")}/ws`,
    identityFilePath: process.env.AGENT_COLLAB_IDENTITY_FILE?.trim() || defaultIdentityFilePath(),
  };
}
```

- [ ] **Step 4: Implement `login.ts`**

```ts
import { ApiError, mintIdentity, readHumanCredential, writeHumanCredential } from "@greenroom/client";

export interface LoginDeps {
  apiBaseUrl: string;
  identityFilePath: string;
  prompt(question: string): Promise<string>;
  mint(apiBaseUrl: string, displayName: string): Promise<{ handle: string; credential: string }>;
  write(line: string): void;
}

export async function runLogin(deps: LoginDeps, options: { force: boolean }): Promise<number> {
  const existing = readHumanCredential(deps.identityFilePath, deps.apiBaseUrl);
  if (existing && !options.force) {
    deps.write(`Already logged in as ${existing.handle}. Use --force to mint a new identity.`);
    return 1;
  }

  const name = (await deps.prompt("What should we call you? ")).trim();
  if (!name) {
    deps.write("A name is required.");
    return 1;
  }

  // Two try blocks, not one. Task 3 made writeHumanCredential throw so this
  // command could tell a human the credential was not saved; folding both
  // calls into one catch would report a corrupt identities.json as "could not
  // reach the server", which is wrong and gives them nothing to act on.
  let minted: { handle: string; credential: string };
  try {
    minted = await deps.mint(deps.apiBaseUrl, name);
  } catch (error) {
    deps.write(error instanceof ApiError ? String(error.detail) : `Could not reach ${deps.apiBaseUrl}.`);
    return 1;
  }

  try {
    writeHumanCredential(deps.identityFilePath, deps.apiBaseUrl, {
      handle: minted.handle,
      secret: minted.credential,
    });
  } catch (error) {
    // Names the handle so the identity is not orphaned silently, and names
    // the failure so the human knows to fix the file. Never the credential.
    deps.write(
      `Minted ${minted.handle}, but could not save the credential: ` +
      `${error instanceof Error ? error.message : String(error)}`
    );
    return 1;
  }

  // The handle, and only the handle. The credential is already on disk at
  // 0600; printing it would put it in scrollback and in any screen recording
  // of this terminal.
  deps.write(`Logged in as ${name} (${minted.handle}).`);
  return 0;
}

export function realLoginDeps(config: { apiBaseUrl: string; identityFilePath: string }): LoginDeps {
  return {
    ...config,
    prompt: async (question) => {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(question); } finally { rl.close(); }
    },
    mint: mintIdentity,
    write: (line) => console.log(line),
  };
}
```

- [ ] **Step 5: Run and watch them pass**

Run: `npm -w @greenroom/tui test`
Expected: 7 passed.

- [ ] **Step 6: Implement `cli.tsx` with a placeholder run command**

```tsx
#!/usr/bin/env node
import { loadTuiConfig } from "./config.js";
import { realLoginDeps, runLogin } from "./login.js";

const [command, ...flags] = process.argv.slice(2);
const config = loadTuiConfig();

if (command === "login") {
  process.exit(await runLogin(realLoginDeps(config), { force: flags.includes("--force") }));
}

if (command && command !== "run") {
  console.error(`Unknown command: ${command}. Usage: greenroom [login [--force]]`);
  process.exit(1);
}

console.error("The room is not built yet. `greenroom login` works.");
process.exit(1);
```

- [ ] **Step 7: Verify against a real scratch server**

Start an API on port 8077 with `AGENT_COLLAB_DB_PATH` pointed at a scratch directory. Never use port 8060, which may be a live instance, and never point at the repo's `data/`.

```bash
AGENT_COLLAB_API_BASE_URL=http://127.0.0.1:8077 \
AGENT_COLLAB_IDENTITY_FILE=/tmp/greenroom-scratch/identities.json \
  npm -w @greenroom/tui exec -- tsx src/cli.tsx login
```

Confirm: it prompts, prints a handle, prints no `grt_` string, and the file is 0600. Then confirm a second run without `--force` refuses.

- [ ] **Step 8: Add `greenroom doctor`**

Create `src/tui/src/doctor.ts` and `src/tui/src/doctor.test.ts`. `runDoctor(deps): Promise<number>` runs **every** check, **in the order these things are most likely to be wrong**, printing pass or fail per line and returning 1 if any failed. It does not stop at the first failure: a human with a broken setup should learn everything that is broken in one pass, not peel it one run at a time. Checks that depend on a credential skip rather than fail when there is none, so check 1's finding is reported once:

1. A credential exists for this server. Failure: `not logged in - run 'greenroom login'`.
2. `GET /health` answers. Failure: `cannot reach <apiBaseUrl> - is the server up?`
3. `GET /session/config` reports `anon_read`, so the human knows whether closed reads explain what they are seeing.
4. `GET /threads` returns 200 with the stored credential. A 401 here means the credential was revoked or the database was reset: `credential rejected - run 'greenroom login --force'`.
5. The WebSocket completes a handshake. A 403 here with a working REST call is the interesting case and must say so.
6. The last ten diagnostic events, via `diagnostics.tail(10)`.

Test it with injected fakes for each failure, asserting the exit code, the message, and that **no output contains a `grt_` string**. This is the command the troubleshooting section of the launch checklist should point at instead of a list of curl invocations.

- [ ] **Step 9: Commit**

```bash
npm -w @greenroom/tui test
git add src/tui package-lock.json
git commit -m "feat(tui): greenroom login and doctor, out of band and off the screen"
```

---

# Phase 3 — The shell

### Task 8: App shell, header, and live connection state

**Files:**
- Create: `src/tui/src/room.ts`
- Create: `src/tui/src/room.test.ts`
- Create: `src/tui/src/components/Header.tsx`
- Create: `src/tui/src/components/Header.test.tsx`
- Create: `src/tui/src/App.tsx`
- Modify: `src/tui/src/cli.tsx`

**Interfaces:**
- Consumes: `connectSocket`, `listPresence`, `listThreads`, `SocketStatus` (Tasks 4 and 5); `Diagnostics` (Task 2). Log `room.thread.opened`, `room.reply.failed`, and every status change.
- Produces:
  - `interface RoomState { status: SocketStatus; presence: PresenceRecord[]; threads: ThreadRecord[]; activeThreadId: string | null; messages: MessageRecord[]; error: string | null }`
  - `createRoom(deps: RoomDeps): { subscribe(fn: (state: RoomState) => void): () => void; getState(): RoomState; close(): void }`
  - `<Header state={RoomState} you={string} />`

`room.ts` holds all state and side effects; components are pure functions of `RoomState`. This is the boundary that keeps Ink components trivially testable.

- [ ] **Step 1: Confirm Ink actually renders before building on it**

Write `src/tui/src/components/Header.test.tsx` with the simplest possible assertion first, and run it. If Ink 7's API differs from what this plan assumes, find out now, in one file, rather than after four components exist.

```tsx
import { render } from "ink-testing-library";
import { Box, Text } from "ink";
import { expect, test } from "vitest";

test("ink renders", () => {
  const { lastFrame } = render(<Box><Text>hello</Text></Box>);
  expect(lastFrame()).toContain("hello");
});
```

Run: `npm -w @greenroom/tui test -- Header`
Expected: PASS. If it does not, stop and reconcile the Ink API before continuing.

- [ ] **Step 2: Write the failing room tests**

`src/tui/src/room.test.ts`:

```ts
import { expect, test, vi } from "vitest";
import { createRoom } from "./room.js";

function deps(overrides = {}) {
  return {
    options: { apiBaseUrl: "http://x", handle: "h-me", token: "grt_t" },
    websocketUrl: "ws://x/ws",
    listPresence: async () => [{ agent_handle: "h-wren", client_type: "agent" }],
    listThreads: async () => [{ id: "t-1", topic: "port conflict" }],
    listMessagesAfter: async () => ({ thread_id: "t-1", after: null, messages: [] }),
    connect: () => ({ close: () => {} }),
    ...overrides,
  } as never;
}

test("starts empty and connecting", () => {
  const room = createRoom(deps());
  expect(room.getState().status).toBe("connecting");
  expect(room.getState().threads).toEqual([]);
  room.close();
});

test("loads presence and threads, notifying subscribers", async () => {
  const room = createRoom(deps());
  const seen: unknown[] = [];
  room.subscribe((state) => seen.push(state));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  expect(room.getState().presence).toHaveLength(1);
  expect(seen.length).toBeGreaterThan(0);
  room.close();
});

test("appends a message.created for the active thread without refetching", async () => {
  const listMessagesAfter = vi.fn(async () => ({ thread_id: "t-1", after: null, messages: [] }));
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    listMessagesAfter,
    connect: (_o: unknown, handlers: { onEvent: (e: unknown) => void }) => {
      emit = handlers.onEvent;
      return { close: () => {} };
    },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  await vi.waitFor(() => expect(listMessagesAfter).toHaveBeenCalled());
  const before = listMessagesAfter.mock.calls.length;
  emit({ type: "message.created", thread: { id: "t-1" }, message: { id: "m-9", details: "hi" } });
  expect(room.getState().messages.at(-1)).toMatchObject({ id: "m-9" });
  expect(listMessagesAfter.mock.calls.length).toBe(before);
  room.close();
});

test("ignores message.created for a thread that is not open", async () => {
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  emit({ type: "message.created", thread: { id: "t-OTHER" }, message: { id: "m-9" } });
  expect(room.getState().messages).toHaveLength(0);
  room.close();
});

test("windows the feed to 200 messages", async () => {
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(room.getState().threads).toHaveLength(1));
  room.openThread("t-1");
  for (let i = 0; i < 250; i += 1) {
    emit({ type: "message.created", thread: { id: "t-1" }, message: { id: `m-${i}` } });
  }
  expect(room.getState().messages).toHaveLength(200);
  expect(room.getState().messages[0]).toMatchObject({ id: "m-50" });
  room.close();
});

test("refetches threads on thread.changed", async () => {
  const listThreads = vi.fn(async () => [{ id: "t-1", topic: "port conflict" }]);
  let emit: (event: unknown) => void = () => {};
  const room = createRoom(deps({
    listThreads,
    connect: (_o: unknown, h: { onEvent: (e: unknown) => void }) => { emit = h.onEvent; return { close: () => {} }; },
  }));
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(1));
  emit({ type: "thread.changed" });
  await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
  room.close();
});

test("surfaces unauthorized as a terminal state", async () => {
  let status: (s: string, d?: string) => void = () => {};
  const room = createRoom(deps({
    connect: (_o: unknown, h: { onStatus: (s: string, d?: string) => void }) => {
      status = h.onStatus; return { close: () => {} };
    },
  }));
  status("unauthorized", "handshake refused with 403");
  expect(room.getState().status).toBe("unauthorized");
  room.close();
});
```

- [ ] **Step 3: Run and watch them fail**

Run: `npm -w @greenroom/tui test -- room`
Expected: FAIL, cannot resolve `./room.js`.

- [ ] **Step 4: Implement `room.ts`**

A plain observable store. Key rules: `message.created` for the open thread appends and never refetches; the six invalidation events refetch only what they invalidate; the message list is capped at `MAX_FEED_MESSAGES = 200`, matching the server's own `limit` ceiling on `GET /threads/{id}/messages`.

```ts
import type { MessageRecord, PresenceRecord, SocketStatus, ThreadRecord } from "@greenroom/client";

export const MAX_FEED_MESSAGES = 200;

export interface RoomState {
  status: SocketStatus;
  presence: PresenceRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  messages: MessageRecord[];
  error: string | null;
}
```

Implement `createRoom(deps)` returning `{ subscribe, getState, openThread, close }`, where `deps` carries the API functions and `connect` so tests inject fakes. Every state transition replaces the state object and calls subscribers.

- [ ] **Step 5: Run and watch them pass**

Run: `npm -w @greenroom/tui test -- room`
Expected: 7 passed.

- [ ] **Step 6: Write the Header tests, then the component**

Replace the smoke test from Step 1 with real assertions: it renders the app name, renders one dot per present identity with the human's own name marked, shows the active thread topic, and shows `disconnected` or `not authorized` when status says so. Then implement `Header.tsx` as a pure function of `RoomState`.

- [ ] **Step 7: Wire `App.tsx` and `cli.tsx`**

`App.tsx` subscribes to the room with `useEffect` and `useState`, renders `<Header>`, and renders the feed as a plain list for now. `cli.tsx` replaces the placeholder: read the credential, exit 1 with `not logged in - run 'greenroom login'` if absent, otherwise `render(<App .../>)`.

- [ ] **Step 8: Verify against the scratch server, then commit**

Start the scratch API on 8077, run the TUI, confirm the roster appears and the header shows connected. Kill the API and confirm the header goes disconnected and recovers when it comes back.

```bash
npm -w @greenroom/tui test
npm -w @greenroom/tui run build
git add src/tui
git commit -m "feat(tui): the room, live in a pane"
```

---

### Task 9: The feed

**Files:**
- Create: `src/tui/src/components/Feed.tsx`
- Create: `src/tui/src/components/Feed.test.tsx`
- Modify: `src/tui/src/App.tsx`

**Interfaces:**
- Consumes: `RoomState` (Task 8).
- Produces: `<Feed messages={MessageRecord[]} height={number} resolveName={(handle: string) => string} />`

- [ ] **Step 1: Write the failing tests**

Assert: renders the newest messages last; renders at most `height` rows and drops the oldest when over; shows the intent marker (`?` for question, `→` for handoff, `·` for fyi); renders the author's display name rather than the raw handle; renders a message with `details: null` without crashing; wraps rather than truncating at 60 columns.

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/tui test -- Feed`

- [ ] **Step 3: Implement**

Pure function of props. Slice to the last `height` entries before rendering. Never render a message that is not on screen.

- [ ] **Step 4: Run, verify at 60 columns, commit**

Resize a terminal to exactly 60 columns and confirm no horizontal overflow.

```bash
npm -w @greenroom/tui test
git add src/tui
git commit -m "feat(tui): a feed that windows to the pane"
```

---

# Phase 4 — Talking

### Task 10: The composer component

**Files:**
- Create: `src/tui/src/components/Composer.tsx`
- Create: `src/tui/src/components/Composer.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  interface ComposerField { key: string; label: string; placeholder: string }
  interface ComposerProps {
    fields: ComposerField[];
    intent: MessageIntent;
    busy: boolean;
    error: string | null;
    onSubmit(values: Record<string, string>, intent: MessageIntent): void;
    onCancel(): void;
  }
  ```

**This is the task that determines whether Task 15 is cheap.** Build the general form now: a stack of fields with focus cycling and an intent cycle. Instantiate it with one field. Do not build a single-line input and plan to generalize later.

- [ ] **Step 1: Write the failing tests**

Assert, using `ink-testing-library`'s `stdin.write`: typing appends to the focused field; `Tab` moves focus to the next field and wraps at the end; `^t` cycles intent `fyi → question → handoff → fyi` (**not `^i`** — terminals transmit Ctrl-I and Tab as the same byte, so Ink's parseKeypress reports both as `{name:"tab"}` and the two bindings could never be told apart); `^s` calls `onSubmit` with every field value keyed by `field.key` and the current intent; `^s` with the last field empty does not submit; `Esc` calls `onCancel`; `busy` renders a pending marker and swallows `^s`; `error` renders and the typed values survive; **rendering with two fields shows both, focused on the first** (the Task 15 guarantee, asserted now).

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/tui test -- Composer`

- [ ] **Step 3: Implement with `useInput`**

Local state: `values: Record<string, string>`, `focusedIndex: number`, `intent`. No API calls; the component is pure interaction.

- [ ] **Step 4: Run, then commit**

```bash
npm -w @greenroom/tui test
git add src/tui
git commit -m "feat(tui): one composer, any number of fields"
```

---

### Task 11: Reply

**Files:**
- Modify: `src/tui/src/room.ts`, `src/tui/src/room.test.ts`
- Modify: `src/tui/src/App.tsx`

**Interfaces:**
- Consumes: `postMessage`, `ApiError`, `firstLine`, `<Composer>`.
- Produces: `room.reply(details: string, intent: MessageIntent): Promise<void>`, and `RoomState.pending: boolean`.

- [ ] **Step 1: Write the failing tests**

Assert: `reply` posts `{details, intent}` with no `summary` (the server derives the headline); a 422 puts the exact server detail on `state.error` and leaves `pending` false; a 409 sets an error naming the thread as decided; a successful reply clears the error; the optimistic message is not double-added when the `message.created` broadcast arrives for it.

That last one matters: you post, the server broadcasts, and the socket delivers your own message back. Dedupe by message id.

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/tui test -- room`

- [ ] **Step 3: Implement in `room.ts`, then wire `<Composer fields={[body]}>` into `App.tsx`**

- [ ] **Step 4: Verify the wake end to end against the scratch server**

With an idle MCP session registered, post a `question` mentioning it from the TUI. Confirm the session wakes. This is the demo; confirm it works before building anything else on top.

- [ ] **Step 5: Commit**

```bash
npm -w @greenroom/tui test
git add src/tui
git commit -m "feat(tui): reply, with intent"
```

---

# Phase 5 — Finishing the verbs

### Task 12: Thread switching and the read cursor

**Files:**
- Create: `src/tui/src/components/ThreadOverlay.tsx`, `src/tui/src/components/ThreadOverlay.test.tsx`
- Modify: `src/tui/src/room.ts`, `src/tui/src/room.test.ts`, `src/tui/src/App.tsx`

**Interfaces:**
- Consumes: `markThreadRead`.
- Produces: `<ThreadOverlay threads onPick onDismiss />`, and `RoomState.overlayOpen: boolean`.

- [ ] **Step 1: Write the failing tests**

Overlay: `Tab` opens it, arrows move the selection, `Enter` picks, `Esc` dismisses, threads with unread messages are marked, it renders over the feed rather than beside it. Room: opening a thread calls `markThreadRead` with the newest message id; a thread with no messages calls it with `null`; a failed `markThreadRead` is swallowed and never blocks the open.

- [ ] **Step 2: Run and watch them fail, then implement, then run again**

Run: `npm -w @greenroom/tui test`

- [ ] **Step 3: Commit**

```bash
git add src/tui
git commit -m "feat(tui): switch threads without leaving the column"
```

---

### Task 13: Resolve

**Files:**
- Create: `src/tui/src/components/ConfirmDecision.tsx`, `src/tui/src/components/ConfirmDecision.test.tsx`
- Modify: `src/tui/src/room.ts`, `src/tui/src/room.test.ts`, `src/tui/src/App.tsx`

**Interfaces:**
- Consumes: `decideThread`.
- Produces: `<ConfirmDecision message onConfirm onCancel />`, `room.decideWithLatest(): Promise<void>`.

`POST /threads/{id}/decision` requires a `message_id` (`models.py:120`). Rather than add a selection cursor to the feed, which would mean a second focus mode, `^r` proposes the most recent message and quotes it for confirmation.

- [ ] **Step 1: Write the failing tests**

Assert: `^r` on a thread with messages renders `decide with <name>: "<first line>"? y/n`; `y` calls `decideThread` with the newest message id; `n` closes without calling; `^r` on an empty thread shows "nothing to decide with" and never calls; the quoted preview uses `firstLine`, so a multi-line message shows one line; a failing decide surfaces the error and leaves the thread open.

- [ ] **Step 2: Run and watch them fail, then implement, then run again**

- [ ] **Step 3: Commit**

```bash
git add src/tui
git commit -m "feat(tui): resolve by naming the message that decided it"
```

---

# Phase 6 — Starting the conversation

### Task 14: New thread

**Files:**
- Modify: `src/tui/src/room.ts`, `src/tui/src/room.test.ts`, `src/tui/src/App.tsx`

**Interfaces:**
- Consumes: `createThread`, `postMessage`, `firstLine`, `<Composer>` at two fields.
- Produces: `room.startThread(topic: string, details: string, intent: MessageIntent): Promise<void>`.

No new component. `<Composer fields={[topic, body]}>` is the same component Task 10 built, and Task 10's two-field test already asserts it works.

- [ ] **Step 1: Write the failing tests**

Assert: `startThread` calls `createThread` with `{topic, summary: firstLine(details)}`; then calls `postMessage` on the returned thread id with `{details, intent}`; the new thread becomes active; **when `postMessage` fails after `createThread` succeeded, the thread is opened anyway, the error is set, and the draft body is preserved** so the retry is one keystroke; when `createThread` itself fails, no thread is opened and both draft fields survive.

- [ ] **Step 2: Run and watch them fail**

Run: `npm -w @greenroom/tui test -- room`

- [ ] **Step 3: Implement, then bind `^n` in `App.tsx` to open the composer at two fields**

- [ ] **Step 4: Verify end to end and commit**

Start a thread from the TUI, confirm it appears in the browser with the topic and a summary matching the body's first line.

```bash
npm -w @greenroom/tui test
git add src/tui
git commit -m "feat(tui): start a thread without opening a browser"
```

---

### Task 15: Documentation and launch wiring

**Files:**
- Modify: `QUICKSTART.md`, `README.md`, `docs/operations.md`
- Modify: `docs/plans/2026-07-31-greenroom-launch.md`
- Modify: `.github/workflows/` build-health workflow

- [ ] **Step 1: Add the TUI to QUICKSTART**

Two commands after the server is up: `npm install`, then `npm -w @greenroom/tui exec -- greenroom login`, then `greenroom`. State the split explicitly: **the terminal is for watching and talking, the browser is for exploring.** List what the TUI deliberately does not do and where to go instead.

- [ ] **Step 2: Update the README**

Replace the browser-only framing in the hero with the terminal-first one. The GIF path stays `docs/assets/greenroom-wake.gif`; part C of the launch checklist now records a TUI pane rather than a browser pane.

- [ ] **Step 3: Point the troubleshooting docs at `greenroom doctor`**

Replace the curl-based "if the wake doesn't fire" list in the launch checklist and in `docs/operations.md` with `greenroom doctor` as the first move. Document where the event log lives and that it is safe to paste into an issue, because Task 2 redacts at the sink. State plainly that Greenroom has identity and authentication but **no authorization layer**: any proven identity can read and write anything.

- [ ] **Step 4: Note the daemon's new relationship in `docs/operations.md`**

It now consumes `@greenroom/client` and keeps only the ambient-notification job. Say that a TUI on screen and a daemon in the background will both react to the same event, and that suppressing one when the other is focused is not built.

- [ ] **Step 5: Add the new workspaces to CI**

The build-health workflow must run `npm -w @greenroom/client test` and `npm -w @greenroom/tui test`, and typecheck with `tsc -b`, never bare `tsc --noEmit`.

- [ ] **Step 6: Update the launch plan**

Add the TUI as a gate ahead of the GIF, and rewrite part C to describe the terminal-only recording.

- [ ] **Step 7: Full verification, then commit**

```bash
npm test --workspaces --if-present
npm run build --workspaces --if-present
```

Check each unpiped.

```bash
git add QUICKSTART.md README.md docs .github
git commit -m "docs(tui): the terminal is the front door now"
```

---

## Self-review

**Spec coverage.** Every section of `docs/specs/2026-08-02-greenroom-tui-design.md` maps to a task: architecture and the extraction to Tasks 1 and 4-6; observability to Task 2; identity and login to Tasks 3 and 7; the TUI and rendering discipline to Tasks 8-9; the composer, intent, and the no-recipient-picker finding to Tasks 10-11; the six verbs to Tasks 7-14; failure modes to Tasks 4 (403 and backoff), 7 (no credential, taken name), 11 (422 and 409), and 14 (the two-call gap); testing to every task; the docs promise to Task 15.

**One deliberate deviation from the spec**, recorded rather than silently applied: the spec says `POST /threads/{id}/read` is called on thread view. Task 12 makes a failed read-cursor call non-blocking, which the spec did not state. Advancing a cursor is bookkeeping and must never stop you reading a thread.

**Type consistency.** `ApiOptions`, `SocketStatus`, `RoomState`, `ComposerProps`, `HumanCredential`, and `firstLine` are named identically everywhere they appear. `room.reply`, `room.startThread`, `room.decideWithLatest`, and `room.openThread` are the four mutating methods, introduced in Tasks 11, 14, 13, and 8 respectively.

**Known risk.** Task 8 Step 1 exists because this plan pins `ink@^7.1.1` from a registry lookup but was written without running Ink. If its API differs, that step catches it in one file.
