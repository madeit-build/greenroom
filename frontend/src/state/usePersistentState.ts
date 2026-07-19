import { useCallback, useState } from "react";

function storageKey(key: string): string {
  return `agent-collab:${key}`;
}

// Constrained to string-valued state: every persisted field (agentName, agentToken,
// agentAvatar, searchQuery, repoFilter, branchFilter, currentView, themePreference,
// browserHostId) stores its raw value, matching the Vue app's storeValue/loadStoredValue
// so a browser carrying over Vue-era localStorage keeps working after cutover.
export function usePersistentState<T extends string>(
  key: string,
  initial: T | (() => T),
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const stored = window.localStorage.getItem(storageKey(key));
    if (stored !== null) return stored as T;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });

  const update = useCallback(
    (next: T) => {
      setValue(next);
      window.localStorage.setItem(storageKey(key), next);
    },
    [key],
  );

  return [value, update];
}
