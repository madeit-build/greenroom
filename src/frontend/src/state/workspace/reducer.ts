import { emptyMessageForm, emptyNewThreadForm, initialState } from "./state";
import type { WorkspaceAction, WorkspaceState } from "./state";

export { initialState };
export type { WorkspaceAction, WorkspaceState };

function nextThemePreference(current: WorkspaceState["themePreference"]): WorkspaceState["themePreference"] {
  if (current === "system") return "dark";
  if (current === "dark") return "light";
  return "system";
}

export function reducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "SELECT_THREAD": {
      const unread = { ...state.unread };
      delete unread[action.threadId];
      return {
        ...state,
        currentThreadId: action.threadId,
        targetMessageId: action.messageId,
        unread,
        decisionLens: "all",
      };
    }

    case "BUMP_UNREAD":
      return {
        ...state,
        unread: { ...state.unread, [action.threadId]: (state.unread[action.threadId] || 0) + 1 },
      };

    case "SET_TARGET_MESSAGE":
      return { ...state, targetMessageId: action.messageId };

    case "SET_VIEW":
      return {
        ...state,
        currentView: action.view,
        drawerTab: action.view === "archive" ? "insights" : state.drawerTab,
      };

    case "SET_SEARCH_QUERY":
      return { ...state, searchQuery: action.value };

    case "SET_REPO_FILTER":
      return { ...state, repoFilter: action.value };

    case "SET_BRANCH_FILTER":
      return { ...state, branchFilter: action.value };

    case "TOGGLE_FILTERS_EXPANDED":
      return { ...state, filtersExpanded: !state.filtersExpanded };

    case "OPEN_DRAWER":
      return { ...state, drawerOpen: true, drawerTab: action.tab ?? state.drawerTab };

    case "CLOSE_DRAWER":
      return { ...state, drawerOpen: false };

    case "SET_DRAWER_TAB":
      return { ...state, drawerTab: action.tab };

    case "SET_DECISION_LENS":
      return { ...state, decisionLens: action.lens };

    case "OPEN_NEW_THREAD_MODAL":
      return {
        ...state,
        followUpContext: null,
        newThreadForm: {
          ...emptyNewThreadForm,
          repo: state.repoFilter.trim(),
          branch: state.branchFilter.trim(),
        },
        showNewThreadModal: true,
      };

    case "CLOSE_NEW_THREAD_MODAL":
      return { ...state, showNewThreadModal: false, followUpContext: null };

    case "OPEN_FOLLOW_UP":
      return {
        ...state,
        followUpContext: action.followUpContext,
        newThreadForm: action.prefill,
        showNewThreadModal: true,
      };

    case "SET_NEW_THREAD_FORM":
      return { ...state, newThreadForm: { ...state.newThreadForm, ...action.form } };

    case "RESET_NEW_THREAD_FORM":
      return {
        ...state,
        newThreadForm: {
          ...emptyNewThreadForm,
          repo: state.repoFilter.trim(),
          branch: state.branchFilter.trim(),
        },
      };

    case "SET_MESSAGE_FORM":
      return { ...state, messageForm: { ...state.messageForm, ...action.form } };

    case "RESET_MESSAGE_FORM":
      return { ...state, messageForm: emptyMessageForm };

    case "TOGGLE_THEME":
      return { ...state, themePreference: nextThemePreference(state.themePreference) };

    case "SET_AGENT_NAME":
      return { ...state, agentName: action.value };

    case "SET_AGENT_TOKEN":
      return { ...state, agentToken: action.value };

    case "SET_AGENT_AVATAR":
      return { ...state, agentAvatar: action.value };

    case "SET_SELECTED_BRIDGE_AGENT":
      return { ...state, selectedBridgeAgentName: action.value };

    case "SET_IDENTITY_HANDLE":
      return { ...state, identityHandle: action.value };

    case "SET_IDENTITY_CREDENTIAL":
      return { ...state, identityCredential: action.value };

    case "CLEAR_IDENTITY":
      return { ...state, identityHandle: null, identityCredential: null };

    case "PUSH_BROWSER_NOTIFICATION":
      return {
        ...state,
        browserNotifications: [
          action.delivery,
          ...state.browserNotifications.filter((candidate) => candidate.id !== action.delivery.id),
        ],
      };

    case "DISMISS_BROWSER_NOTIFICATION":
      return {
        ...state,
        browserNotifications: state.browserNotifications.filter((candidate) => candidate.id !== action.deliveryId),
      };

    case "HYDRATE":
      return { ...state, ...action.state };

    default:
      return state;
  }
}
