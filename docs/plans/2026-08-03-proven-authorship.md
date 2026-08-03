# Proven Authorship Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a reader when a message's display name no longer belongs to the identity that
signed it, and stay silent otherwise.

**Architecture:** A pure rule function per surface, duplicated because `src/frontend` sits
outside the root npm workspaces and cannot import `@greenroom/client`. Each surface's renderer
calls its own copy. The rule takes the message's `author`, its `author_handle`, and the identity
roster, and returns either `null` or a note to render.

**Tech Stack:** TypeScript, React, Ink (TUI), Vitest both sides.

## Global Constraints

- The string `verified` must never appear in rendered output. Each surface has a test asserting
  its absence.
- No checkmark, shield, or other reassurance iconography. `⚠` on the warning case only.
- Name comparison is case-insensitive, matching the server's mention resolution
  (`mentions.py` lowercases roster keys).
- A `null` or absent `author_handle` renders nothing.
- Both surfaces use identical test case names and identical fixture data.

## Spec

`docs/specs/2026-08-03-proven-authorship-design.md`

## File Structure

| File | Responsibility |
| --- | --- |
| `src/tui/src/authorship.ts` | Create. The pure rule, TUI copy. |
| `src/tui/src/authorship.test.ts` | Create. Five cases. |
| `src/tui/src/components/Feed.tsx` | Modify. Renders the note. Two lines plus a prop. |
| `src/tui/src/components/Feed.test.tsx` | Modify. Rendering assertions. |
| `src/tui/src/App.tsx` | Modify. Wires the roster into the new `Feed` prop. |
| `src/frontend/src/lib/authorship.ts` | Create. The pure rule, web copy. |
| `src/frontend/src/lib/authorship.test.ts` | Create. Same cases as the TUI copy. |
| `src/frontend/src/lib/authorship.drift.test.ts` | Create. Fails if the two rule copies diverge. |
| `src/frontend/src/features/workspace/MessageCard.tsx` | Modify. Renders the note. |
| `src/frontend/src/features/workspace/MessageCard.test.tsx` | Modify. Rendering assertions. |

**Ownership note:** Task 2 is the only task touching `Feed.tsx`, which belongs to the
navigation and input cluster. It is deliberately isolated so it can be handed to that cluster's
owner without splitting any other task.

---

### Task 1: The rule, TUI copy

**Files:**
- Create: `src/tui/src/authorship.ts`
- Test: `src/tui/src/authorship.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `type AuthorshipNote = { kind: "renamed"; currentName: string } | { kind: "reused"; currentName: string | null }` and
  `authorshipNote(author: string, authorHandle: string | null | undefined, roster: ReadonlyArray<{ handle: string; display_name: string }>): AuthorshipNote | null`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { authorshipNote } from "./authorship.js";

const ROSTER = [
  { handle: "agt_kestrel", display_name: "kestrel" },
  { handle: "agt_juniper", display_name: "juniper" },
];

describe("authorshipNote", () => {
  it("says nothing when the name still belongs to its signer", () => {
    expect(authorshipNote("kestrel", "agt_kestrel", ROSTER)).toBeNull();
  });

  it("names the author's current name when they renamed away", () => {
    expect(authorshipNote("hollow-otter", "agt_juniper", ROSTER)).toEqual({
      kind: "renamed",
      currentName: "juniper",
    });
  });

  it("warns when the name is now held by a different identity", () => {
    expect(authorshipNote("kestrel", "agt_juniper", ROSTER)).toEqual({
      kind: "reused",
      currentName: "juniper",
    });
  });

  it("says nothing when the message carries no handle", () => {
    expect(authorshipNote("kestrel", null, ROSTER)).toBeNull();
    expect(authorshipNote("kestrel", undefined, ROSTER)).toBeNull();
  });

  it("says nothing when the signing handle is not in the roster", () => {
    expect(authorshipNote("hollow-otter", "agt_vanished", ROSTER)).toBeNull();
  });

  // Reconciles the spec's two statements about an unresolvable signer: it
  // renders nothing when the name is simply unheld (nothing truthful to say),
  // but still warns when the name is actively held by someone else, because
  // that is misleading whether or not the signer can be named.
  it("still warns on a reused name even when the signer cannot be named", () => {
    expect(authorshipNote("kestrel", "agt_vanished", ROSTER)).toEqual({
      kind: "reused",
      currentName: null,
    });
  });

  it("compares names case-insensitively, like the server's mention resolution", () => {
    expect(authorshipNote("KESTREL", "agt_kestrel", ROSTER)).toBeNull();
  });

  it("never emits the word verified", () => {
    const note = authorshipNote("kestrel", "agt_juniper", ROSTER);
    expect(JSON.stringify(note)).not.toContain("verified");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd src/tui && npx vitest run src/authorship.test.ts`
Expected: FAIL — cannot resolve `./authorship.js`.

- [ ] **Step 3: Write the implementation**

```ts
// A display name is self-chosen and can change hands. The handle is what the
// server authenticated. This compares the two and reports only what a reader
// does not already know.
//
// Deliberately NOT a "verified" signal: every message in a thread is
// authenticated, so a mark on all of them would carry no information, and a
// mark that is always present is one nobody reads.

export type AuthorshipNote =
  | { kind: "renamed"; currentName: string }
  | { kind: "reused"; currentName: string | null };

interface RosterRow {
  handle: string;
  display_name: string;
}

export function authorshipNote(
  author: string,
  authorHandle: string | null | undefined,
  roster: ReadonlyArray<RosterRow>,
): AuthorshipNote | null {
  // Predates the mechanism. Nobody can change history, and a warning that
  // fires on ordinary old messages teaches readers to dismiss the glyph.
  if (!authorHandle) return null;

  const signedName = author.trim().toLowerCase();
  const holder = roster.find((row) => row.display_name.trim().toLowerCase() === signedName);
  const signerName = roster.find((row) => row.handle === authorHandle)?.display_name ?? null;

  if (holder?.handle === authorHandle) return null;
  // Held by nobody: the signer renamed away. Informational, and only if we can
  // actually name them - otherwise there is nothing truthful to say.
  if (!holder) return signerName ? { kind: "renamed", currentName: signerName } : null;
  // Held by someone else: the name reads as an identity it is not.
  return { kind: "reused", currentName: signerName };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd src/tui && npx vitest run src/authorship.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add src/tui/src/authorship.ts src/tui/src/authorship.test.ts
git commit -m "feat(tui): the rule for when a display name no longer means its signer"
```

---

### Task 2: Render it in the TUI feed

> **This is the `Feed.tsx` task.** Hand to the navigation cluster's owner if that is what was
> agreed. Nothing else in this plan touches this file.

**Files:**
- Modify: `src/tui/src/components/Feed.tsx`
- Modify: `src/tui/src/App.tsx:223`
- Test: `src/tui/src/components/Feed.test.tsx`

**Interfaces:**
- Consumes: `authorshipNote` and `AuthorshipNote` from Task 1 (`../authorship.js`).
- Produces: a new required `FeedProps` field
  `identities: ReadonlyArray<{ handle: string; display_name: string }>`.

**Why a new prop rather than reusing `resolveName`:** `resolveName` is
`(handle) => displayNameFor(state, handle)`, which falls back to returning its input when the
handle is unknown. That makes "resolved" and "not in the roster" indistinguishable, and this
rule has to tell them apart. Note also that `Feed` currently calls `resolveName(message.author)`
with a *display name*, not a handle — it works only because of that same fallback. Do not
extend that pattern.

- [ ] **Step 1: Write the failing test**

Add to `src/tui/src/components/Feed.test.tsx`. The existing `message()` helper needs
`author_handle`; add it to the helper's defaults as `null` so existing tests are unaffected.

```tsx
const ROSTER = [
  { handle: "agt_kestrel", display_name: "kestrel" },
  { handle: "agt_juniper", display_name: "juniper" },
];

test("says nothing about authorship when the name still belongs to its signer", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "kestrel", author_handle: "agt_kestrel" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).not.toContain("now ");
  expect(frame).not.toContain("⚠");
});

test("names the author's current name when they renamed away", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "hollow-otter", author_handle: "agt_juniper" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("now juniper");
  expect(frame).not.toContain("⚠");
});

test("warns when a name is now held by a different identity", () => {
  const { lastFrame } = render(
    <Feed
      messages={[message({ author: "kestrel", author_handle: "agt_juniper" })]}
      height={10}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  const frame = lastFrame() ?? "";
  expect(frame).toContain("⚠");
  expect(frame).toContain("different identity");
});

test("never renders the word verified", () => {
  const { lastFrame } = render(
    <Feed
      messages={[
        message({ id: "m-1", author: "kestrel", author_handle: "agt_kestrel" }),
        message({ id: "m-2", author: "kestrel", author_handle: "agt_juniper" }),
      ]}
      height={20}
      resolveName={identity}
      identities={ROSTER}
    />
  );
  expect(lastFrame() ?? "").not.toContain("verified");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd src/tui && npx vitest run src/components/Feed.test.tsx`
Expected: FAIL — `identities` is not a known prop, and no note renders.

- [ ] **Step 3: Implement**

In `src/tui/src/components/Feed.tsx`, add the import:

```tsx
import { authorshipNote, type AuthorshipNote } from "../authorship.js";
```

Add to `FeedProps`:

```tsx
  // The roster itself rather than a resolver: `resolveName` falls back to
  // returning the handle when it is unknown, which would make "not in the
  // roster" indistinguishable from "resolved".
  identities: ReadonlyArray<{ handle: string; display_name: string }>;
```

Add above `MessageRow`:

```tsx
function authorshipText(note: AuthorshipNote): string {
  if (note.kind === "renamed") return ` · now ${note.currentName}`;
  return note.currentName
    ? ` ⚠ different identity — now ${note.currentName}`
    : " ⚠ different identity";
}
```

Change `MessageRowProps` and `MessageRow`:

```tsx
interface MessageRowProps {
  message: MessageRecord;
  resolveName: (handle: string) => string;
  identities: ReadonlyArray<{ handle: string; display_name: string }>;
}

function MessageRow({ message, resolveName, identities }: MessageRowProps) {
  const { caption, body } = bodyFor(message);
  const action = (message.action_requested ?? "").trim();
  const note = authorshipNote(message.author, message.author_handle, identities);
  return (
    <Box flexDirection="column">
      <Text>
        <Text color={markerColor(message.intent)}>{intentMarker(message.intent)} </Text>
        <Text bold>{resolveName(message.author)}</Text>
        {note ? (
          <Text dimColor={note.kind === "renamed"} color={note.kind === "reused" ? "yellow" : undefined}>
            {authorshipText(note)}
          </Text>
        ) : null}
      </Text>
      {caption ? <Text dimColor>{caption}</Text> : null}
      <Text>{body}</Text>
      {action ? <Text color="yellow">{`action requested: ${action}`}</Text> : null}
    </Box>
  );
}
```

Thread the prop through `Feed`:

```tsx
export function Feed({ messages, height, offset = 0, resolveName, identities }: FeedProps) {
```

and at the `MessageRow` call site:

```tsx
          <MessageRow key={message.id} message={message} resolveName={resolveName} identities={identities} />
```

In `src/tui/src/App.tsx`, at the `<Feed .../>` usage around line 223, add:

```tsx
              identities={state.identities}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd src/tui && npx vitest run`
Expected: PASS, all suites. Existing `Feed` tests must be updated to pass `identities={[]}`;
with an empty roster the rule returns `null` for every message, so no existing assertion changes.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck --workspace=@greenroom/tui`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add src/tui/src/components/Feed.tsx src/tui/src/components/Feed.test.tsx src/tui/src/App.tsx
git commit -m "feat(tui): the feed says when a name no longer means its signer"
```

---

### Task 3: The rule, web copy

**Files:**
- Create: `src/frontend/src/lib/authorship.ts`
- Test: `src/frontend/src/lib/authorship.test.ts`

**Interfaces:**
- Consumes: **Task 1 must be complete.** This task copies `src/tui/src/authorship.ts` and
  `src/tui/src/authorship.test.ts` byte-for-byte; neither exists until Task 1 lands. Do not
  start this task out of order.
- Produces: the same `AuthorshipNote` type and `authorshipNote` function as Task 1, at
  `src/frontend/src/lib/authorship.ts`.

**This is a deliberate duplicate of Task 1**, not an oversight. `src/frontend` is not in the
root workspaces, keeps its own lockfile and CI job, and does not depend on `@greenroom/client`.
The spec records the drift risk this creates.

The code is **not** repeated in this task on purpose. Two copies of the rule inside the plan
would be a second source of truth that could itself drift. Copy from the Task 1 file, and the
drift guard in Step 5 mechanically enforces that the copy is exact.

- [ ] **Step 1: Write the failing test**

Copy `src/tui/src/authorship.test.ts` verbatim, changing only the import specifier to
`"./authorship"` (the frontend's Vite/TS setup does not use `.js` specifiers). Case names and
fixture data must stay identical to the TUI copy so a diff between the two files is visible to
a reviewer.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd src/frontend && npx vitest run src/lib/authorship.test.ts`
Expected: FAIL — cannot resolve `./authorship`.

- [ ] **Step 3: Write the implementation**

Copy `src/tui/src/authorship.ts` verbatim. Add this line to the top comment block:

```ts
// Duplicated from src/tui/src/authorship.ts. src/frontend is outside the root
// npm workspaces and cannot import @greenroom/client. Keep the two in step;
// their test files are intentionally identical so a diff is obvious.
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd src/frontend && npx vitest run src/lib/authorship.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Write the drift guard**

Matching case names across two suites is a convention, and conventions are enforced by whoever
remembers them. This turns it into a failing test instead. Create
`src/frontend/src/lib/authorship.drift.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

// Comments differ on purpose: the web copy carries an extra note saying it is a
// duplicate. Only the executable code has to match.
function code(path: string): string {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"))
    .join("\n");
}

describe("the duplicated authorship rule", () => {
  it("has not drifted from the TUI copy", () => {
    const web = resolve(here, "authorship.ts");
    const tui = resolve(here, "../../../tui/src/authorship.ts");
    expect(code(web)).toBe(code(tui));
  });
});
```

- [ ] **Step 6: Run the guard and prove it has teeth**

Run: `cd src/frontend && npx vitest run src/lib/authorship.drift.test.ts`
Expected: PASS.

Then temporarily change one character of the rule in `src/tui/src/authorship.ts` (for example
`return null` to `return undefined as never` in the no-handle branch), re-run the guard, and
confirm it FAILS. Revert the change. A guard that cannot fail is not a guard.

- [ ] **Step 7: Commit**

```bash
git add src/frontend/src/lib/authorship.ts src/frontend/src/lib/authorship.test.ts src/frontend/src/lib/authorship.drift.test.ts
git commit -m "feat(frontend): the rule for when a display name no longer means its signer"
```

---

### Task 4: Render it in the web message card

**Files:**
- Modify: `src/frontend/src/features/workspace/MessageCard.tsx`
- Test: `src/frontend/src/features/workspace/MessageCard.test.tsx`

**Interfaces:**
- Consumes: `authorshipNote` from Task 3 (`@/lib/authorship`), and the existing
  `useIdentityRoster()` hook already used by `App.tsx`.
- Produces: nothing further.

- [ ] **Step 1: Write the failing test**

Add to `src/frontend/src/features/workspace/MessageCard.test.tsx`, following the file's
existing `renderMessageCard` helper. Mock `useIdentityRoster` to return:

```ts
[
  { handle: "agt_kestrel", display_name: "kestrel", avatar: null },
  { handle: "agt_juniper", display_name: "juniper", avatar: null },
]
```

```tsx
it("says nothing about authorship when the name still belongs to its signer", () => {
  renderMessageCard(<MessageCard {...props({ author: "kestrel", author_handle: "agt_kestrel" })} />);
  expect(screen.queryByText(/different identity/)).toBeNull();
  expect(screen.queryByText(/now /)).toBeNull();
});

it("names the author's current name when they renamed away", () => {
  renderMessageCard(<MessageCard {...props({ author: "hollow-otter", author_handle: "agt_juniper" })} />);
  expect(screen.getByText(/now juniper/)).toBeInTheDocument();
});

it("warns when a name is now held by a different identity", () => {
  renderMessageCard(<MessageCard {...props({ author: "kestrel", author_handle: "agt_juniper" })} />);
  expect(screen.getByText(/different identity/)).toBeInTheDocument();
});

it("never renders the word verified", () => {
  const { container } = renderMessageCard(
    <MessageCard {...props({ author: "kestrel", author_handle: "agt_juniper" })} />
  );
  expect(container.textContent).not.toContain("verified");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd src/frontend && npx vitest run src/features/workspace/MessageCard.test.tsx`
Expected: FAIL — no authorship text rendered.

- [ ] **Step 3: Implement**

Add imports to `MessageCard.tsx`:

```tsx
import { authorshipNote } from "@/lib/authorship";
import { useIdentityRoster } from "@/lib/api/queries";
```

Both paths are verified: `useIdentityRoster` is exported from
`src/frontend/src/lib/api/queries.ts`, and `App.tsx` already consumes it the same way.

Inside the component, above `return`:

```tsx
  const { data: identityRoster } = useIdentityRoster();
  const note = authorshipNote(message.author, message.author_handle, identityRoster ?? []);
```

Replace the author name block:

```tsx
            <div>
              <p className="font-semibold">{message.author}</p>
              {note ? (
                <p className={cn("text-xs", note.kind === "reused" ? "text-destructive" : "text-muted-foreground")}>
                  {note.kind === "renamed"
                    ? `now ${note.currentName}`
                    : note.currentName
                      ? `⚠ different identity — now ${note.currentName}`
                      : "⚠ different identity"}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">{new Date(message.created_at).toLocaleString()}</p>
            </div>
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd src/frontend && npx vitest run`
Expected: PASS, all suites.

- [ ] **Step 5: Build**

Run: `cd src/frontend && npm run build`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add src/frontend/src/features/workspace/MessageCard.tsx src/frontend/src/features/workspace/MessageCard.test.tsx
git commit -m "feat(frontend): the message card says when a name no longer means its signer"
```

---

## Final verification

- [ ] `cd src/tui && npx vitest run` — all pass
- [ ] `cd src/frontend && npx vitest run` — all pass
- [ ] `npm run typecheck --workspaces --if-present` — clean
- [ ] `cd src/frontend && npm run build` — clean
- [ ] `uv run pytest -q` — unchanged, no backend edits in this plan
- [ ] `grep -rn "verified" src/tui/src src/frontend/src --include=*.ts --include=*.tsx | grep -v "\.test\."` — no
      matches in non-test source
- [ ] The drift guard was proven to fail when the two rule copies diverge (Task 3, Step 6), not
      merely observed to pass
