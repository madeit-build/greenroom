export const IDENTITY_HANDLE_KEY = "agent-collab:identityHandle";

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
}

// Same shape as browserHostStorageKey() in App.tsx: read the durable value back
// out of localStorage rather than minting a second one on every load.
//
// The stored handle is verified against GET /identities before it is trusted,
// not just read back. A handle can outlive the identity it names -- a restored
// database, a fresh volume, or (once) an unmigrated tab left open -- and every
// write route now 404s a handle the server does not hold, so a tab that trusted
// localStorage forever would simply stop being able to post with no way to
// recover. If the stored handle is gone, this re-resolves from scratch.
export async function resolveIdentityHandle(
  apiBaseUrl: string,
  displayName: string,
  avatar: string | null
): Promise<string | null> {
  const stored = window.localStorage.getItem(IDENTITY_HANDLE_KEY);
  const wanted = displayName.trim().toLowerCase();

  try {
    const rosterResponse = await fetch(`${apiBaseUrl}/identities`);
    if (!rosterResponse.ok) {
      return null;
    }
    const roster = (await rosterResponse.json()) as RosterRow[];

    if (stored && roster.some((row) => row.handle === stored)) {
      return stored;
    }
    // Past here the stored handle (if any) is stale. It is left in place only
    // until a replacement is written below, so a failed re-resolve cannot leave
    // the browser with neither.
    if (!wanted) {
      return null;
    }

    const existing = roster.find((row) => row.display_name === wanted);
    if (existing) {
      window.localStorage.setItem(IDENTITY_HANDLE_KEY, existing.handle);
      return existing.handle;
    }

    const mintResponse = await fetch(`${apiBaseUrl}/identities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: wanted, avatar })
    });
    if (!mintResponse.ok) {
      return null;
    }
    const minted = (await mintResponse.json()) as RosterRow;
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, minted.handle);
    return minted.handle;
  } catch {
    // The browser stays usable without an identity; the composer simply cannot
    // post until the API comes back.
    return null;
  }
}
