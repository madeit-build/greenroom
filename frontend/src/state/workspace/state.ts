import type {
  AgentDeliveryRecord,
  DecisionLens,
  DrawerTab,
  FollowUpContext,
  MessageForm,
  NewThreadForm,
  ThemePreference,
  ViewMode,
} from "@/types";
import { defaultAvatarForAgent } from "@/lib/format";

export interface WorkspaceState {
  currentThreadId: string | null;
  targetMessageId: string | null;
  unread: Record<string, number>;

  currentView: ViewMode;
  searchQuery: string;
  repoFilter: string;
  branchFilter: string;
  filtersExpanded: boolean;

  drawerOpen: boolean;
  drawerTab: DrawerTab;
  decisionLens: DecisionLens;

  showNewThreadModal: boolean;
  followUpContext: FollowUpContext | null;
  newThreadForm: NewThreadForm;
  messageForm: MessageForm;

  themePreference: ThemePreference;

  agentName: string;
  agentToken: string;
  agentAvatar: string;
  selectedBridgeAgentName: string;
  // Resolved by identity.ts's resolveIdentityHandle() and set once on load;
  // null until that resolves (or if the identities API is unreachable).
  identityHandle: string | null;

  browserNotifications: AgentDeliveryRecord[];
}

export const emptyNewThreadForm: NewThreadForm = {
  topic: "",
  summary: "",
  repo: "",
  branch: "",
  tags: "",
  initialSummary: "",
  initialDetails: "",
  initialAction: "",
  initialArtifacts: "",
};

export const emptyMessageForm: MessageForm = {
  details: "",
  action: "",
  artifacts: "",
  intent: "fyi",
};

export const initialState: WorkspaceState = {
  currentThreadId: null,
  targetMessageId: null,
  unread: {},

  currentView: "needs-input",
  searchQuery: "",
  repoFilter: "",
  branchFilter: "",
  filtersExpanded: false,

  drawerOpen: false,
  drawerTab: "map",
  decisionLens: "all",

  showNewThreadModal: false,
  followUpContext: null,
  newThreadForm: emptyNewThreadForm,
  messageForm: emptyMessageForm,

  themePreference: "system",

  agentName: "agent",
  agentToken: "",
  agentAvatar: defaultAvatarForAgent("agent"),
  selectedBridgeAgentName: "agent",
  identityHandle: null,

  browserNotifications: [],
};

export type WorkspaceAction =
  | { type: "SELECT_THREAD"; threadId: string; messageId: string | null }
  | { type: "BUMP_UNREAD"; threadId: string }
  | { type: "SET_TARGET_MESSAGE"; messageId: string | null }
  | { type: "SET_VIEW"; view: ViewMode }
  | { type: "SET_SEARCH_QUERY"; value: string }
  | { type: "SET_REPO_FILTER"; value: string }
  | { type: "SET_BRANCH_FILTER"; value: string }
  | { type: "TOGGLE_FILTERS_EXPANDED" }
  | { type: "OPEN_DRAWER"; tab?: DrawerTab }
  | { type: "CLOSE_DRAWER" }
  | { type: "SET_DRAWER_TAB"; tab: DrawerTab }
  | { type: "SET_DECISION_LENS"; lens: DecisionLens }
  | { type: "OPEN_NEW_THREAD_MODAL" }
  | { type: "CLOSE_NEW_THREAD_MODAL" }
  | { type: "OPEN_FOLLOW_UP"; followUpContext: FollowUpContext; prefill: NewThreadForm }
  | { type: "SET_NEW_THREAD_FORM"; form: Partial<NewThreadForm> }
  | { type: "RESET_NEW_THREAD_FORM" }
  | { type: "SET_MESSAGE_FORM"; form: Partial<MessageForm> }
  | { type: "RESET_MESSAGE_FORM" }
  | { type: "TOGGLE_THEME" }
  | { type: "SET_AGENT_NAME"; value: string }
  | { type: "SET_AGENT_TOKEN"; value: string }
  | { type: "SET_AGENT_AVATAR"; value: string }
  | { type: "SET_SELECTED_BRIDGE_AGENT"; value: string }
  | { type: "SET_IDENTITY_HANDLE"; value: string | null }
  | { type: "PUSH_BROWSER_NOTIFICATION"; delivery: AgentDeliveryRecord }
  | { type: "DISMISS_BROWSER_NOTIFICATION"; deliveryId: string }
  | { type: "HYDRATE"; state: Partial<WorkspaceState> };
