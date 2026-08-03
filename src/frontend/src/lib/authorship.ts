// Duplicated from src/tui/src/authorship.ts. src/frontend is outside the root
// npm workspaces and cannot import @greenroom/client. authorship.drift.test.ts
// fails if the two copies' executable code diverges, so this is enforced rather
// than merely intended.
//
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
  // Absence of a record, not evidence of anything. A null handle means the
  // message predates handles being recorded, and firing a warning on it would
  // assert "something is wrong" where the truth is "we do not know". The
  // warning means one specific checkable thing; making it mean two would make
  // it mean neither. This reasoning expires if a null ever comes to mean the
  // write path failed rather than the message being historical.
  if (!authorHandle) return null;

  const signedName = author.trim().toLowerCase();
  const holder = roster.find((row) => row.display_name.trim().toLowerCase() === signedName);
  const signerName = roster.find((row) => row.handle === authorHandle)?.display_name ?? null;

  if (holder?.handle === authorHandle) return null;
  // Held by nobody: the signer renamed away. Informational, and only when we
  // can actually name them - otherwise there is nothing truthful to say.
  if (!holder) return signerName ? { kind: "renamed", currentName: signerName } : null;
  // Held by someone else: the name reads as an identity it is not. Worth
  // warning about whether or not the signer can be named.
  return { kind: "reused", currentName: signerName };
}
