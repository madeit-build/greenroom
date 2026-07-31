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
export function deriveSlot(cwd: string, harness: string): string {
  const workspace = cwd.replace(/\/+$/, "").toLowerCase();
  const client = harness.trim().toLowerCase();
  return createHash("sha256").update(`${workspace}:${client}`).digest("hex").slice(0, 32);
}
