export const IDENTITY_HANDLE_KEY = "agent-collab:identityHandle";

interface RosterRow {
  handle: string;
  display_name: string;
  avatar: string | null;
}

// Same shape as browserHostStorageKey() in App.tsx: read the durable value back
// out of localStorage rather than minting a second one on every load.
export async function resolveIdentityHandle(
  apiBaseUrl: string,
  displayName: string,
  avatar: string | null
): Promise<string | null> {
  const stored = window.localStorage.getItem(IDENTITY_HANDLE_KEY);
  if (stored) {
    return stored;
  }

  const wanted = displayName.trim().toLowerCase();
  if (!wanted) {
    return null;
  }

  try {
    const rosterResponse = await fetch(`${apiBaseUrl}/identities`);
    if (!rosterResponse.ok) {
      return null;
    }
    const roster = (await rosterResponse.json()) as RosterRow[];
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
