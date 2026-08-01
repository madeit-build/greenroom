// All thread selection routes through SELECT_THREAD (use useSelectThread).
// URL `?thread=&message=` is a mirror wired at App integration, not a second
// source of truth. Seams must not set `currentThreadId` any other way and must
// not write the URL directly — dispatching SELECT_THREAD is the single
// side-effect site (it clears that thread's unread and resets the decision
// lens), matching the Vue app's `watch(currentThreadId)`.
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer } from "react";
import type { Dispatch, ReactNode } from "react";
import type { ThemePreference, ViewMode } from "@/types";
import { onCredentialIssued, onUnauthorized } from "@/lib/api/client";
import {
  IDENTITY_CREDENTIAL_KEY,
  IDENTITY_HANDLE_KEY,
  clearStoredIdentity,
  readStoredIdentity,
  storeCredential,
} from "@/identity";
import { usePersistentState } from "../usePersistentState";
import { initialState, reducer } from "./reducer";
import type { WorkspaceAction, WorkspaceState } from "./reducer";

export interface WorkspaceContextValue {
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [persistedAgentName, setPersistedAgentName] = usePersistentState("agentName", initialState.agentName);
  const [persistedAgentToken, setPersistedAgentToken] = usePersistentState("agentToken", initialState.agentToken);
  const [persistedAgentAvatar, setPersistedAgentAvatar] = usePersistentState(
    "agentAvatar",
    initialState.agentAvatar,
  );
  const [persistedSearchQuery, setPersistedSearchQuery] = usePersistentState(
    "searchQuery",
    initialState.searchQuery,
  );
  const [persistedRepoFilter, setPersistedRepoFilter] = usePersistentState("repoFilter", initialState.repoFilter);
  const [persistedBranchFilter, setPersistedBranchFilter] = usePersistentState(
    "branchFilter",
    initialState.branchFilter,
  );
  const [persistedView, setPersistedView] = usePersistentState<ViewMode>("currentView", initialState.currentView);
  const [persistedTheme, setPersistedTheme] = usePersistentState<ThemePreference>(
    "themePreference",
    initialState.themePreference,
  );

  const [state, dispatch] = useReducer(reducer, undefined, () => {
    // Optimistic, cache-only -- readStoredIdentity() never touches the
    // network (see its doc comment). This is what lets App.tsx's cold-open
    // gate decide synchronously, on first render, whether to show the app
    // shell or <WelcomeScreen>.
    const storedIdentity = readStoredIdentity();
    return {
      ...initialState,
      agentName: persistedAgentName,
      agentToken: persistedAgentToken,
      agentAvatar: persistedAgentAvatar,
      searchQuery: persistedSearchQuery,
      repoFilter: persistedRepoFilter,
      branchFilter: persistedBranchFilter,
      currentView: persistedView,
      themePreference: persistedTheme,
      filtersExpanded: Boolean(persistedSearchQuery || persistedRepoFilter || persistedBranchFilter),
      identityHandle: storedIdentity?.handle ?? null,
      identityCredential: storedIdentity?.credential ?? null,
    };
  });

  useEffect(() => setPersistedAgentName(state.agentName), [state.agentName, setPersistedAgentName]);
  useEffect(() => setPersistedAgentToken(state.agentToken), [state.agentToken, setPersistedAgentToken]);
  useEffect(() => setPersistedAgentAvatar(state.agentAvatar), [state.agentAvatar, setPersistedAgentAvatar]);
  useEffect(() => setPersistedSearchQuery(state.searchQuery), [state.searchQuery, setPersistedSearchQuery]);
  useEffect(() => setPersistedRepoFilter(state.repoFilter), [state.repoFilter, setPersistedRepoFilter]);
  useEffect(() => setPersistedBranchFilter(state.branchFilter), [state.branchFilter, setPersistedBranchFilter]);
  useEffect(() => setPersistedView(state.currentView), [state.currentView, setPersistedView]);
  useEffect(() => {
    setPersistedTheme(state.themePreference);
    document.documentElement.dataset.theme = state.themePreference;
  }, [state.themePreference, setPersistedTheme]);

  // identityHandle/identityCredential are not usePersistentState fields --
  // they can legitimately be null (usePersistentState is string-only), and
  // clearing on 401 has to remove the localStorage key entirely rather than
  // persist an empty string a future readStoredIdentity() would trust.
  useEffect(() => {
    if (state.identityHandle) {
      window.localStorage.setItem(IDENTITY_HANDLE_KEY, state.identityHandle);
    } else {
      window.localStorage.removeItem(IDENTITY_HANDLE_KEY);
    }
  }, [state.identityHandle]);
  useEffect(() => {
    if (state.identityCredential) {
      window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, state.identityCredential);
    } else {
      window.localStorage.removeItem(IDENTITY_CREDENTIAL_KEY);
    }
  }, [state.identityCredential]);

  // client.ts stays dependency-light: it only knows to call whatever is
  // registered here, not about localStorage or React state itself. This is
  // the one place both are wired together, matching the mcp-server
  // adapter's identity.ts (acceptIssuedCredential/invalidateCredential).
  useEffect(() => {
    onCredentialIssued((credential) => {
      storeCredential(credential);
      dispatch({ type: "SET_IDENTITY_CREDENTIAL", value: credential });
    });
    onUnauthorized(() => {
      clearStoredIdentity();
      dispatch({ type: "CLEAR_IDENTITY" });
    });
    return () => {
      onCredentialIssued(null);
      onUnauthorized(null);
    };
  }, [dispatch]);

  const value = useMemo(() => ({ state, dispatch }), [state]);

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const context = useContext(WorkspaceContext);
  if (!context) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider");
  }
  return context;
}

export function useIdentity(): { handle: string | null; credential: string | null } {
  const { state } = useWorkspace();
  return { handle: state.identityHandle, credential: state.identityCredential };
}

// The single, canonical way to change the selected thread. Dispatches
// SELECT_THREAD, which is the only place currentThreadId/targetMessageId,
// unread, and decisionLens change together. Seams call this instead of
// dispatching SELECT_THREAD directly or touching the URL themselves.
export function useSelectThread(): (threadId: string, messageId?: string | null) => void {
  const { dispatch } = useWorkspace();
  return useCallback(
    (threadId: string, messageId: string | null = null) => {
      dispatch({ type: "SELECT_THREAD", threadId, messageId });
    },
    [dispatch],
  );
}
