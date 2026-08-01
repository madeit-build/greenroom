import { createHash } from "node:crypto";

// The slot only ever picks a default from the roster. It is deliberately not an
// identity: a moved repository changes the slot, and the roster still shows you
// who you were, so the miss is an ordinary flow rather than a lockout.
//
// The path is case-folded, which is wrong on a case-sensitive filesystem —
// /code/A and /code/a would share a slot. That is the right trade here: a slot
// collision offers you the wrong default, which you can decline, while a slot
// miss on a path the shell capitalised differently would silently mint a second
// identity for one workspace.
// The workspace half of the slot, which is NOT always process.cwd(). The launch
// script has to `cd` into the adapter to find its own node_modules, so by the
// time the server runs, cwd is the adapter directory -- the same constant for
// every caller. It captures the real workspace into this variable first.
export function workspacePath(): string {
  return process.env.AGENT_COLLAB_WORKSPACE?.trim() || process.cwd();
}

export function deriveSlot(cwd: string, harness: string): string {
  const workspace = cwd.replace(/\/+$/, "").toLowerCase();
  const client = harness.trim().toLowerCase();
  return createHash("sha256").update(`${workspace}:${client}`).digest("hex").slice(0, 32);
}
