import { createContext, useContext, useEffect, useMemo, useReducer } from "react";
import type { Dispatch, ReactNode } from "react";
import type { ThemePreference, ViewMode } from "@/types";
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

  const [state, dispatch] = useReducer(reducer, undefined, () => ({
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
  }));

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

export function useIdentity(): { name: string; token: string } {
  const { state } = useWorkspace();
  return { name: state.agentName, token: state.agentToken };
}
