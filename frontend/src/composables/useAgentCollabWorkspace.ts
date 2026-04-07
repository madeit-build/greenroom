import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type {
  AgentDeliveryRecord,
  BridgeEventRecord,
  BridgeRuntimeConfigRecord,
  BridgeStatusRecord,
  DecisionLens,
  DecisionLensOption,
  DecisionLensSummary,
  DrawerArtifact,
  DrawerTab,
  FollowUpContext,
  MessageForm,
  MessageIntentChip,
  MessageRecord,
  NewThreadForm,
  PresenceRecord,
  SessionConfig,
  ThemePreference,
  ThreadDetail,
  ThreadContextLink,
  ThreadRecord,
  TimelineMilestone,
  ViewMode,
  WorkflowTone,
} from "@/types";
import { parseExplicitMentions } from "@/utils/mentions";

function storageKey(key: string): string {
  return `agent-collab:${key}`;
}

function storeValue(key: string, value: string): void {
  window.localStorage.setItem(storageKey(key), value);
}

function loadStoredValue(key: string, fallback = ""): string {
  return window.localStorage.getItem(storageKey(key)) ?? fallback;
}

export function defaultAvatarForAgent(name: string): string {
  const normalized = name.trim().toLowerCase();
  return normalized ? normalized.slice(0, 2).toUpperCase() : "•";
}

export function relativeTime(dateString: string | null): string {
  if (!dateString) return "";
  const delta = Date.now() - new Date(dateString).getTime();
  const minutes = Math.max(0, Math.floor(delta / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function normalizedTags(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizedArtifacts(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function combinedMessageText(message: MessageRecord): string {
  return `${message.summary || ""}\n${message.details || ""}\n${message.action_requested || ""}`;
}

function messageTime(message: MessageRecord): number {
  return new Date(message.created_at).getTime();
}

function decisionScore(message: MessageRecord): number {
  const summary = (message.summary || "").trim();
  const details = (message.details || "").trim();
  return summary.length + Math.min(details.length, 320) + (message.artifacts.length * 80);
}

function askScore(message: MessageRecord): number {
  return ((message.action_requested || "").trim().length * 2) + Math.min((message.details || "").trim().length, 180);
}

function artifactScore(message: MessageRecord): number {
  return (message.artifacts.length * 100) + Math.min((message.details || "").trim().length, 120);
}

function handoffScore(message: MessageRecord): number {
  const summary = (message.summary || "").trim().toLowerCase();
  const details = (message.details || "").trim().toLowerCase();
  let score = 0;
  if (summary.startsWith("created follow-up thread:")) score += 200;
  if (details.includes("follow-up thread")) score += 80;
  if (details.includes("handoff")) score += 60;
  if (details.includes("review")) score += 40;
  if (details.includes("take it from here")) score += 40;
  return score;
}

export function useAgentCollabWorkspace() {
  const sessionConfig = ref<SessionConfig | null>(null);
  const threads = ref<ThreadRecord[]>([]);
  const presence = ref<PresenceRecord[]>([]);
  const currentThreadId = ref<string | null>(null);
  const currentThreadDetail = ref<ThreadDetail | null>(null);
  const parentThreadDetail = ref<ThreadDetail | null>(null);
  const searchQuery = ref("");
  const repoFilter = ref("");
  const branchFilter = ref("");
  const filtersExpanded = ref(false);
  const currentView = ref<ViewMode>("needs-input");
  const drawerOpen = ref(false);
  const drawerTab = ref<DrawerTab>("map");
  const decisionLens = ref<DecisionLens>("all");
  const showNewThreadModal = ref(false);
  const followUpContext = ref<FollowUpContext | null>(null);
  const targetMessageId = ref<string | null>(null);
  const connectionStatus = ref("live updates connecting…");
  const themePreference = ref<ThemePreference>("system");
  const unread = ref<Record<string, number>>({});
  const agentName = ref("agent");
  const agentToken = ref("");
  const agentAvatar = ref("M");
  const bridgeStatuses = ref<BridgeStatusRecord[]>([]);
  const bridgeEvents = ref<BridgeEventRecord[]>([]);
  const bridgeConfig = ref<BridgeRuntimeConfigRecord | null>(null);
  const bridgeConfigDraft = ref<BridgeRuntimeConfigRecord | null>(null);
  const selectedBridgeAgentName = ref<string>("agent");
  const browserNotifications = ref<AgentDeliveryRecord[]>([]);
  const browserDeliveryInFlight = ref(false);

  const newThreadForm = ref<NewThreadForm>({
    topic: "",
    summary: "",
    repo: "",
    branch: "",
    tags: "",
    initialSummary: "",
    initialDetails: "",
    initialAction: "",
    initialArtifacts: "",
  });

  const messageForm = ref<MessageForm>({
    summary: "",
    details: "",
    action: "",
    artifacts: "",
  });

  let heartbeatTimer: number | null = null;
  let bridgePollTimer: number | null = null;
  let socket: WebSocket | null = null;

  function currentAgentName(): string {
    return agentName.value.trim().toLowerCase();
  }

  function setAgentName(value: string): void {
    agentName.value = value;
  }

  function setAgentAvatar(value: string): void {
    agentAvatar.value = value;
  }

  function setAgentToken(value: string): void {
    agentToken.value = value;
  }

  function currentBrowserHostId(): string {
    const existing = loadStoredValue("browserHostId");
    if (existing) return existing;
    const generated = `browser-${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}`;
    storeValue("browserHostId", generated);
    return generated;
  }

  function workflowSignal(thread: ThreadRecord): { label: string; tone: WorkflowTone } {
    const actor = (thread.last_message_author || thread.created_by || "").toLowerCase();
    const mine = currentAgentName();
    if (thread.status !== "open") {
      return { label: "resolved", tone: "muted" };
    }
    if (thread.has_action_requested) {
      if (mine && actor && actor !== mine) {
        return { label: "needs my input", tone: "mine" };
      }
      return { label: "needs follow-up", tone: "theirs" };
    }
    if (mine && actor === mine) {
      return { label: "with others", tone: "muted" };
    }
    return { label: "active", tone: "muted" };
  }

  async function loadBridgeStatuses(): Promise<void> {
    bridgeStatuses.value = await api<BridgeStatusRecord[]>("/bridge/status", { method: "GET" });
    if (!selectedBridgeAgentName.value) {
      selectedBridgeAgentName.value = currentAgentName() || bridgeStatuses.value[0]?.agent_name || "agent";
    }
  }

  async function loadBridgeConfig(agent = selectedBridgeAgentName.value || currentAgentName()): Promise<void> {
    if (!agent) return;
    selectedBridgeAgentName.value = agent;
    bridgeConfig.value = await api<BridgeRuntimeConfigRecord>(`/bridge/config?agent_name=${encodeURIComponent(agent)}`, {
      method: "GET",
    });
    bridgeConfigDraft.value = { ...bridgeConfig.value };
  }

  async function loadBridgeEvents(agent = selectedBridgeAgentName.value || currentAgentName()): Promise<void> {
    const query = agent ? `?agent_name=${encodeURIComponent(agent)}&limit=30` : "?limit=30";
    bridgeEvents.value = await api<BridgeEventRecord[]>(`/bridge/events${query}`, { method: "GET" });
  }

  async function refreshBridgeSurface(): Promise<void> {
    await loadBridgeStatuses();
    const targetAgent = selectedBridgeAgentName.value || currentAgentName() || bridgeStatuses.value[0]?.agent_name || "agent";
    await Promise.all([loadBridgeConfig(targetAgent), loadBridgeEvents(targetAgent)]);
  }

  async function saveBridgeConfig(): Promise<void> {
    if (!bridgeConfigDraft.value) return;
    bridgeConfig.value = await api<BridgeRuntimeConfigRecord>("/bridge/config", {
      method: "PUT",
      body: JSON.stringify(bridgeConfigDraft.value),
    });
    bridgeConfigDraft.value = { ...bridgeConfig.value };
    await refreshBridgeSurface();
  }

  const knownAgentHandles = computed(() => {
    const handles = new Set<string>();
    const addHandle = (value: string | null | undefined) => {
      const normalized = (value || "").trim().toLowerCase();
      if (normalized) handles.add(normalized);
    };

    addHandle(agentName.value);
    presence.value.forEach((record) => addHandle(record.agent_name));
    threads.value.forEach((thread) => {
      addHandle(thread.created_by);
      addHandle(thread.last_message_author);
    });
    currentMessages.value.forEach((message) => addHandle(message.author));
    parentThreadDetail.value?.messages.forEach((message) => addHandle(message.author));

    return Array.from(handles);
  });

  function messageIntentChips(message: MessageRecord): MessageIntentChip[] {
    const text = combinedMessageText(message);
    const chips: MessageIntentChip[] = [];
    const seen = new Set<string>();
    const mentions = parseExplicitMentions(text, knownAgentHandles.value);

    for (const label of mentions.broadcasts) {
      if (!seen.has(label)) {
        seen.add(label);
        chips.push({ key: label, label, tone: "broadcast" });
      }
    }

    for (const handle of mentions.targeted) {
      const label = `@${handle}`;
      if (!seen.has(label)) {
        seen.add(label);
        chips.push({ key: label, label, tone: "targeted" });
      }
    }

    if ((message.action_requested || "").trim()) {
      chips.push({ key: "action-requested", label: "action requested", tone: "action" });
    }

    return chips;
  }

  function isDecisionMessage(message: MessageRecord): boolean {
    const summary = (message.summary || "").trim();
    const details = (message.details || "").trim();
    return Boolean(
      summary
      && summary !== "No summary"
      && (details.length >= 140 || summary.length >= 36 || message.artifacts.length > 0),
    );
  }

  function isOpenAskMessage(message: MessageRecord): boolean {
    return Boolean((message.action_requested || "").trim());
  }

  function isArtifactMessage(message: MessageRecord): boolean {
    return message.artifacts.length > 0;
  }

  function isHandoffMessage(message: MessageRecord): boolean {
    const summary = (message.summary || "").trim();
    const details = (message.details || "").trim().toLowerCase();
    return Boolean(
      summary.startsWith("Created follow-up thread:")
      || details.includes("follow-up thread")
      || details.includes("handoff")
      || details.includes("review")
      || details.includes("take it from here"),
    );
  }

  function buildThreadUrl(threadId: string, messageId: string | null = null): string {
    const url = new URL(window.location.origin);
    url.searchParams.set("thread", threadId);
    if (messageId) {
      url.searchParams.set("message", messageId);
    }
    return `${url.pathname}${url.search}`;
  }

  function threadUrlForDelivery(delivery: AgentDeliveryRecord): string | null {
    if (delivery.thread_url) return delivery.thread_url;
    if (delivery.thread_id) return buildThreadUrl(delivery.thread_id, delivery.message_id || null);
    return null;
  }

  function syncLocationState(): void {
    const url = new URL(window.location.href);
    if (currentThreadId.value) {
      url.searchParams.set("thread", currentThreadId.value);
    } else {
      url.searchParams.delete("thread");
    }
    if (targetMessageId.value) {
      url.searchParams.set("message", targetMessageId.value);
    } else {
      url.searchParams.delete("message");
    }
    window.history.replaceState({}, "", url);
  }

  function restoreLocationState(): void {
    const url = new URL(window.location.href);
    currentThreadId.value = url.searchParams.get("thread");
    targetMessageId.value = url.searchParams.get("message");
  }

  function requestedThreadIdFromLocation(): string | null {
    return new URL(window.location.href).searchParams.get("thread");
  }

  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers || {});
    headers.set("Content-Type", "application/json");
    if (agentName.value.trim()) headers.set("X-Agent-Name", agentName.value.trim());
    if (agentToken.value.trim()) headers.set("X-Agent-Token", agentToken.value.trim());
    const response = await fetch(path, { ...init, headers });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error((payload as { detail?: string }).detail || `Request failed with ${response.status}`);
    }
    return (await response.json()) as T;
  }

  function persistSession(): void {
    storeValue("agentName", agentName.value.trim());
    storeValue("agentToken", agentToken.value.trim());
    storeValue("agentAvatar", agentAvatar.value.trim());
    storeValue("searchQuery", searchQuery.value.trim());
    storeValue("repoFilter", repoFilter.value.trim());
    storeValue("branchFilter", branchFilter.value.trim());
    storeValue("currentView", currentView.value);
    storeValue("themePreference", themePreference.value);
  }

  function restoreSession(): void {
    agentName.value = loadStoredValue("agentName", "agent");
    agentToken.value = loadStoredValue("agentToken");
    agentAvatar.value = loadStoredValue("agentAvatar", defaultAvatarForAgent(agentName.value));
    searchQuery.value = loadStoredValue("searchQuery");
    repoFilter.value = loadStoredValue("repoFilter");
    branchFilter.value = loadStoredValue("branchFilter");
    currentView.value = (loadStoredValue("currentView", "needs-input") as ViewMode) || "needs-input";
    themePreference.value = (loadStoredValue("themePreference", "system") as ThemePreference) || "system";
    filtersExpanded.value = Boolean(searchQuery.value || repoFilter.value || branchFilter.value);
  }

  function applyTheme(): void {
    document.documentElement.dataset.theme = themePreference.value;
  }

  async function loadSessionConfig(): Promise<void> {
    sessionConfig.value = await api<SessionConfig>("/session/config", { method: "GET" });
    document.title = sessionConfig.value.app_name;
    if (!loadStoredValue("agentName")) {
      agentName.value = sessionConfig.value.default_agent_name || "agent";
    }
    if (!loadStoredValue("agentAvatar")) {
      agentAvatar.value = defaultAvatarForAgent(agentName.value);
    }
  }

  function threadQueryString(): string {
    const params = new URLSearchParams();
    if (searchQuery.value.trim()) params.set("topic", searchQuery.value.trim());
    if (repoFilter.value.trim()) params.set("repo", repoFilter.value.trim());
    if (branchFilter.value.trim()) params.set("branch", branchFilter.value.trim());
    params.set("limit", "200");
    return `?${params.toString()}`;
  }

  async function loadThreads(opts: { maintainSelection?: boolean } = {}): Promise<void> {
    threads.value = await api<ThreadRecord[]>(`/threads${threadQueryString()}`, { method: "GET" });
    const requestedThreadId = requestedThreadIdFromLocation();
    if (!opts.maintainSelection) {
      const preferred = requestedThreadId
        ? requestedThreadId
        : currentThreadId.value && threads.value.some((thread) => thread.id === currentThreadId.value)
          ? currentThreadId.value
          : filteredThreads.value[0]?.id ?? null;
      currentThreadId.value = preferred;
    }
    if (
      currentThreadId.value
      && currentThreadId.value !== requestedThreadId
      && !threads.value.some((thread) => thread.id === currentThreadId.value)
    ) {
      currentThreadId.value = filteredThreads.value[0]?.id ?? null;
    }
  }

  async function loadPresence(): Promise<void> {
    presence.value = await api<PresenceRecord[]>("/presence", { method: "GET" });
  }

  async function heartbeatPresence(): Promise<void> {
    if (!agentName.value.trim()) return;
    await api<PresenceRecord>("/presence/heartbeat", {
      method: "POST",
      body: JSON.stringify({
        client_type: "browser",
        current_repo: repoFilter.value.trim() || currentThread.value?.repo || null,
        current_branch: branchFilter.value.trim() || currentThread.value?.branch || null,
        avatar: agentAvatar.value.trim() || defaultAvatarForAgent(agentName.value),
      }),
    });
  }

  async function heartbeatBrowserHost(): Promise<void> {
    const normalizedAgent = currentAgentName();
    if (!normalizedAgent) return;
    const hostId = currentBrowserHostId();
    await api(`/agents/${encodeURIComponent(normalizedAgent)}/hosts/heartbeat`, {
      method: "POST",
      body: JSON.stringify({
        host_id: hostId,
        host_type: "browser",
        display_name: `${normalizedAgent} Browser`,
        capabilities: ["notify", "claim", "acknowledge", "open_thread_url"],
        metadata: {
          app_url: window.location.origin,
          client_id: hostId,
          current_thread_id: currentThreadId.value,
          user_agent: navigator.userAgent,
        },
        priority: 50,
      }),
    });
  }

  function dismissBrowserNotification(deliveryId: string): void {
    browserNotifications.value = browserNotifications.value.filter((delivery) => delivery.id !== deliveryId);
  }

  async function acknowledgeBrowserDelivery(deliveryId: string): Promise<void> {
    await api(
      `/agents/${encodeURIComponent(currentAgentName())}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(currentBrowserHostId())}`,
      { method: "POST" },
    );
  }

  async function releaseBrowserDelivery(deliveryId: string): Promise<void> {
    await api(
      `/agents/${encodeURIComponent(currentAgentName())}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(currentBrowserHostId())}`,
      { method: "POST" },
    );
  }

  async function claimBrowserDelivery(): Promise<AgentDeliveryRecord | null> {
    try {
      return await api<AgentDeliveryRecord>(
        `/agents/${encodeURIComponent(currentAgentName())}/deliveries/claim?host_id=${encodeURIComponent(currentBrowserHostId())}`,
        { method: "POST" },
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("No pending delivery found")) {
        return null;
      }
      throw error;
    }
  }

  async function loadThread(threadId: string | null): Promise<void> {
    if (!threadId) {
      currentThreadDetail.value = null;
      parentThreadDetail.value = null;
      return;
    }
    currentThreadDetail.value = await api<ThreadDetail>(`/threads/${threadId}`, { method: "GET" });
    parentThreadDetail.value = currentThreadDetail.value.thread.parent_thread_id
      ? await api<ThreadDetail>(`/threads/${currentThreadDetail.value.thread.parent_thread_id}`, { method: "GET" })
      : null;
    unread.value[threadId] = 0;
    const lastMessage = currentThreadDetail.value.messages.at(-1);
    if (lastMessage) {
      await api(`/threads/${threadId}/read?last_read_message_id=${encodeURIComponent(lastMessage.id)}`, { method: "POST" });
    }
    await nextTick();
    focusTargetMessage();
  }

  async function focusDeliveryTarget(delivery: AgentDeliveryRecord): Promise<void> {
    if (delivery.thread_id) {
      await selectThread(delivery.thread_id, delivery.message_id);
      return;
    }
    if (delivery.message_id) {
      targetMessageId.value = delivery.message_id;
      syncLocationState();
      await nextTick();
      focusTargetMessage();
    }
  }

  async function selectThread(threadId: string, messageId: string | null = null): Promise<void> {
    currentThreadId.value = threadId;
    targetMessageId.value = messageId;
    syncLocationState();
    await loadThread(threadId);
    await heartbeatBrowserHost().catch(() => {});
  }

  function resetMessageForm(): void {
    messageForm.value = { summary: "", details: "", action: "", artifacts: "" };
  }

  function resetNewThreadForm(): void {
    newThreadForm.value = {
      topic: "",
      summary: "",
      repo: repoFilter.value.trim() || "",
      branch: branchFilter.value.trim() || "",
      tags: "",
      initialSummary: "",
      initialDetails: "",
      initialAction: "",
      initialArtifacts: "",
    };
  }

  function openNewThreadModal(): void {
    followUpContext.value = null;
    resetNewThreadForm();
    showNewThreadModal.value = true;
  }

  function closeNewThreadModal(): void {
    showNewThreadModal.value = false;
    followUpContext.value = null;
  }

  function openFollowUp(message: MessageRecord): void {
    if (!currentThread.value) return;
    followUpContext.value = {
      parentThreadId: currentThread.value.id,
      parentTopic: currentThread.value.topic,
      sourceMessageId: message.id,
      sourceMessageLabel: message.summary || "source message",
    };
    resetNewThreadForm();
    newThreadForm.value.topic = `Follow-up: ${message.summary || currentThread.value.topic}`;
    newThreadForm.value.summary = `Split from ${currentThread.value.topic}`;
    newThreadForm.value.repo = currentThread.value.repo || "";
    newThreadForm.value.branch = currentThread.value.branch || "";
    newThreadForm.value.tags = currentThread.value.tags.join(", ");
    newThreadForm.value.initialSummary = message.summary || "Follow-up";
    newThreadForm.value.initialDetails = message.details || "";
    newThreadForm.value.initialAction = message.action_requested || "";
    showNewThreadModal.value = true;
  }

  async function postFollowUpBacklink(newThread: ThreadRecord): Promise<void> {
    if (!followUpContext.value) return;
    await api(`/threads/${followUpContext.value.parentThreadId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        summary: `Created follow-up thread: ${newThread.topic}`,
        details: `Opened follow-up thread [${newThread.topic}](${buildThreadUrl(newThread.id)}) from this message context.`,
        artifacts: [],
      }),
    });
  }

  async function createThread(): Promise<void> {
    const created = await api<ThreadRecord>("/threads", {
      method: "POST",
      body: JSON.stringify({
        topic: newThreadForm.value.topic.trim(),
        summary: newThreadForm.value.summary.trim(),
        repo: newThreadForm.value.repo.trim() || null,
        branch: newThreadForm.value.branch.trim() || null,
        tags: normalizedTags(newThreadForm.value.tags),
        parent_thread_id: followUpContext.value?.parentThreadId || null,
        source_message_id: followUpContext.value?.sourceMessageId || null,
      }),
    });

    if (
      newThreadForm.value.initialSummary.trim() ||
      newThreadForm.value.initialDetails.trim() ||
      newThreadForm.value.initialAction.trim() ||
      newThreadForm.value.initialArtifacts.trim()
    ) {
      await api(`/threads/${created.id}/messages`, {
        method: "POST",
        body: JSON.stringify({
          summary: newThreadForm.value.initialSummary.trim() || "Kickoff",
          details: newThreadForm.value.initialDetails.trim() || null,
          action_requested: newThreadForm.value.initialAction.trim() || null,
          artifacts: normalizedArtifacts(newThreadForm.value.initialArtifacts),
        }),
      });
    }

    await postFollowUpBacklink(created);
    closeNewThreadModal();
    resetNewThreadForm();
    await loadThreads();
    await selectThread(created.id);
  }

  async function sendMessage(): Promise<void> {
    if (!currentThreadId.value) return;
    await api(`/threads/${currentThreadId.value}/messages`, {
      method: "POST",
      body: JSON.stringify({
        summary: messageForm.value.summary.trim() || null,
        details: messageForm.value.details.trim() || null,
        action_requested: messageForm.value.action.trim() || null,
        artifacts: normalizedArtifacts(messageForm.value.artifacts),
      }),
    });
    resetMessageForm();
    await loadThreads({ maintainSelection: true });
    await loadThread(currentThreadId.value);
  }

  async function resolveThread(): Promise<void> {
    if (!currentThreadId.value) return;
    await api(`/threads/${currentThreadId.value}/resolve`, {
      method: "POST",
      body: JSON.stringify({
        resolution_note: messageForm.value.details.trim() || "Resolved from workspace.",
      }),
    });
    await loadThreads({ maintainSelection: true });
    await loadThread(currentThreadId.value);
  }

  function focusTargetMessage(): void {
    const workspaceContent = document.querySelector(".workspace-content");
    if (!targetMessageId.value) {
      workspaceContent?.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    const target = document.getElementById(`message-${targetMessageId.value}`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function jumpToMilestone(milestone: TimelineMilestone): void {
    drawerTab.value = "map";
    drawerOpen.value = true;
    targetMessageId.value = milestone.targetMessageId;
    syncLocationState();
    nextTick(() => focusTargetMessage());
  }

  function toggleTheme(): void {
    themePreference.value = themePreference.value === "system"
      ? "dark"
      : themePreference.value === "dark"
        ? "light"
        : "system";
    applyTheme();
    persistSession();
  }

  function upsertBrowserNotification(delivery: AgentDeliveryRecord): void {
    browserNotifications.value = [
      delivery,
      ...browserNotifications.value.filter((candidate) => candidate.id !== delivery.id),
    ];
  }

  async function openBrowserNotification(delivery: AgentDeliveryRecord): Promise<void> {
    dismissBrowserNotification(delivery.id);
    const url = threadUrlForDelivery(delivery);
    if (url) {
      const target = new URL(url, window.location.origin);
      const threadId = target.searchParams.get("thread");
      const messageId = target.searchParams.get("message");
      if (threadId) {
        await selectThread(threadId, messageId);
        return;
      }
    }
    await focusDeliveryTarget(delivery);
  }

  async function notifyBrowserDelivery(delivery: AgentDeliveryRecord): Promise<void> {
    const targetsCurrentThread = Boolean(delivery.thread_id && delivery.thread_id === currentThreadId.value);
    upsertBrowserNotification(delivery);

    if (targetsCurrentThread) {
      await focusDeliveryTarget(delivery);
      return;
    }

    if ("Notification" in window && Notification.permission === "granted") {
      const notification = new Notification(delivery.summary || "New agent-collab delivery", {
        body: delivery.details || delivery.action_requested || "Open the thread for context.",
        tag: delivery.id,
      });
      notification.onclick = () => {
        window.focus();
        openBrowserNotification(delivery).catch(() => {});
        notification.close();
      };
    }
  }

  async function consumeBrowserDeliveries(): Promise<void> {
    if (browserDeliveryInFlight.value || !currentAgentName()) return;
    browserDeliveryInFlight.value = true;
    try {
      while (true) {
        const delivery = await claimBrowserDelivery();
        if (!delivery) break;
        try {
          await notifyBrowserDelivery(delivery);
          await acknowledgeBrowserDelivery(delivery.id);
        } catch (error) {
          await releaseBrowserDelivery(delivery.id).catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      console.error("browser delivery consume failed", error);
    } finally {
      browserDeliveryInFlight.value = false;
    }
  }

  function connectWebSocket(): void {
    socket?.close();
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
    socket.onopen = () => {
      connectionStatus.value = "live updates connected";
      socket?.send("ready");
    };
    socket.onclose = () => {
      connectionStatus.value = "live updates reconnecting…";
      window.setTimeout(connectWebSocket, 1500);
    };
    socket.onmessage = async ({ data }) => {
      const payload = JSON.parse(data) as { type: string; thread?: { id: string }; message?: { id: string; author?: string } };
      if (payload.type === "presence.updated" || payload.type === "presence.changed") {
        await loadPresence();
        return;
      }
      if (payload.type === "delivery.changed") {
        await consumeBrowserDeliveries();
        return;
      }
      if (payload.type === "thread.changed") {
        await loadThreads({ maintainSelection: true });
        if (currentThreadId.value) {
          await loadThread(currentThreadId.value);
        }
        return;
      }
      if (payload.type === "thread.resolved") {
        await loadThreads({ maintainSelection: true });
        if (currentThreadId.value) {
          await loadThread(currentThreadId.value);
        }
        return;
      }
      if (!payload.thread?.id) {
        await loadThreads({ maintainSelection: true });
        return;
      }
      const currentAgent = currentAgentName();
      if (payload.thread.id !== currentThreadId.value && payload.message?.author?.toLowerCase() !== currentAgent) {
        unread.value[payload.thread.id] = (unread.value[payload.thread.id] || 0) + 1;
      }
      await loadThreads({ maintainSelection: true });
      if (payload.thread.id === currentThreadId.value) {
        if (payload.message?.id) {
          targetMessageId.value = payload.message.id;
        }
        await loadThread(currentThreadId.value);
      }
    };
  }

  const currentThread = computed(() => currentThreadDetail.value?.thread ?? null);
  const currentMessages = computed(() => currentThreadDetail.value?.messages || []);

  const currentThreadContext = computed<ThreadContextLink>(() => {
    const thread = currentThread.value;
    if (!thread?.parent_thread_id) {
      return { parentThread: null, sourceMessage: null };
    }

    const parentThread = parentThreadDetail.value?.thread
      ?? threads.value.find((candidate) => candidate.id === thread.parent_thread_id)
      ?? null;
    const sourceMessage = parentThreadDetail.value?.messages.find((message) => message.id === thread.source_message_id) ?? null;

    return { parentThread, sourceMessage };
  });

  const filteredThreads = computed(() => {
    const ordered = [...threads.value].sort((left, right) => {
      const leftDate = new Date(left.latest_message_at || left.updated_at).getTime();
      const rightDate = new Date(right.latest_message_at || right.updated_at).getTime();
      return rightDate - leftDate;
    });

    switch (currentView.value) {
      case "needs-input":
        return ordered.filter((thread) => thread.status === "open" && workflowSignal(thread).tone === "mine");
      case "pending":
        return ordered.filter((thread) => thread.status === "open" && thread.has_action_requested);
      case "resolved":
      case "archive":
        return ordered.filter((thread) => thread.status === "resolved");
      case "recent":
      default:
        return ordered.filter((thread) => thread.status === "open");
    }
  });

  const topPresence = computed(() => presence.value.slice(0, 4));

  const drawerArtifacts = computed<DrawerArtifact[]>(() => {
    const seen = new Set<string>();
    const artifacts: DrawerArtifact[] = [];
    for (const message of currentMessages.value) {
      for (const artifact of message.artifacts || []) {
        const key = `${artifact}:${message.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        artifacts.push({ value: artifact, author: message.author, createdAt: message.created_at });
      }
    }
    return artifacts;
  });

  const timelineMilestones = computed<TimelineMilestone[]>(() => {
    const thread = currentThread.value;
    if (!thread) return [];
    const milestones: TimelineMilestone[] = [
      { kind: "kickoff", title: "Thread opened", copy: thread.summary, at: thread.created_at, targetMessageId: null },
    ];

    for (const message of currentMessages.value) {
      const summary = (message.summary || "").trim();
      const details = (message.details || "").trim();

      if (summary.startsWith("Created follow-up thread:")) {
        milestones.push({
          kind: "follow-up",
          title: summary,
          copy: details || "Follow-up thread created.",
          at: message.created_at,
          targetMessageId: message.id,
        });
        continue;
      }

      if (message.action_requested) {
        milestones.push({
          kind: "action",
          title: summary || "Action requested",
          copy: message.action_requested,
          at: message.created_at,
          targetMessageId: message.id,
        });
        continue;
      }

      if (summary && summary !== "No summary" && (details.length >= 140 || summary.length >= 36 || message.artifacts.length > 0)) {
        milestones.push({
          kind: "decision",
          title: summary,
          copy: details || "Decision point",
          at: message.created_at,
          targetMessageId: message.id,
        });
      }
    }

    if (thread.resolved_at) {
      milestones.push({
        kind: "resolution",
        title: "Thread resolved",
        copy: thread.resolution_note || "Resolution recorded.",
        at: thread.resolved_at,
        targetMessageId: null,
      });
    }

    return milestones;
  });

  const decisionLensOptions = computed<DecisionLensOption[]>(() => {
    const messages = currentMessages.value;
    return [
      { key: "all", label: "All", count: messages.length },
      { key: "decisions", label: "Decisions", count: messages.filter(isDecisionMessage).length },
      { key: "open-asks", label: "Open asks", count: messages.filter(isOpenAskMessage).length },
      { key: "artifacts", label: "Artifacts", count: messages.filter(isArtifactMessage).length },
      { key: "handoffs", label: "Handoffs", count: messages.filter(isHandoffMessage).length },
    ];
  });

  const lensMessages = computed(() => {
    const messages = [...currentMessages.value];
    switch (decisionLens.value) {
      case "decisions":
        return messages
          .filter(isDecisionMessage)
          .sort((left, right) => decisionScore(right) - decisionScore(left) || messageTime(right) - messageTime(left));
      case "open-asks":
        return messages
          .filter(isOpenAskMessage)
          .sort((left, right) => askScore(right) - askScore(left) || messageTime(right) - messageTime(left));
      case "artifacts":
        return messages
          .filter(isArtifactMessage)
          .sort((left, right) => artifactScore(right) - artifactScore(left) || messageTime(right) - messageTime(left));
      case "handoffs":
        return messages
          .filter(isHandoffMessage)
          .sort((left, right) => handoffScore(right) - handoffScore(left) || messageTime(right) - messageTime(left));
      case "all":
      default:
        return messages;
    }
  });

  const lensEmptyCopy = computed(() => {
    switch (decisionLens.value) {
      case "decisions":
        return "No decision-heavy messages in this thread yet.";
      case "open-asks":
        return "No open asks are currently captured in the thread.";
      case "artifacts":
        return "No artifact-bearing messages in this thread yet.";
      case "handoffs":
        return "No obvious handoff moments in this thread yet.";
      case "all":
      default:
        return "No messages in this thread yet.";
    }
  });

  const decisionLensSummary = computed<DecisionLensSummary>(() => {
    const count = lensMessages.value.length;
    switch (decisionLens.value) {
      case "decisions":
        return {
          key: "decisions",
          label: "Decisions",
          description: "Pull the strongest decision points to the top so the thread reads like a distilled record.",
          countLabel: `${count} decision${count === 1 ? "" : "s"}`,
          emptyCopy: "No decision-heavy messages in this thread yet.",
        };
      case "open-asks":
        return {
          key: "open-asks",
          label: "Open asks",
          description: "Surface unresolved asks first so you can respond without rereading the whole thread.",
          countLabel: `${count} open ask${count === 1 ? "" : "s"}`,
          emptyCopy: "No open asks are currently captured in the thread.",
        };
      case "artifacts":
        return {
          key: "artifacts",
          label: "Artifacts",
          description: "Bias toward messages that carry references, files, and concrete implementation breadcrumbs.",
          countLabel: `${count} artifact message${count === 1 ? "" : "s"}`,
          emptyCopy: "No artifact-bearing messages in this thread yet.",
        };
      case "handoffs":
        return {
          key: "handoffs",
          label: "Handoffs",
          description: "Highlight moments where work was delegated, split, or explicitly passed along.",
          countLabel: `${count} handoff${count === 1 ? "" : "s"}`,
          emptyCopy: "No obvious handoff moments in this thread yet.",
        };
      case "all":
      default:
        return {
          key: "all",
          label: "All activity",
          description: "Read the full thread chronologically with every decision, ask, artifact, and handoff intact.",
          countLabel: `${count} message${count === 1 ? "" : "s"}`,
          emptyCopy: "No messages in this thread yet.",
        };
    }
  });

  watch([agentName, agentToken, agentAvatar, searchQuery, repoFilter, branchFilter, currentView], () => {
    persistSession();
  });

  watch(themePreference, () => {
    applyTheme();
    persistSession();
  });

  watch(currentThreadId, () => {
    syncLocationState();
  });

  watch(currentView, () => {
    if (currentView.value === "archive") {
      drawerTab.value = "insights";
    }
  });

  watch(currentThreadId, () => {
    decisionLens.value = "all";
  });

  watch(selectedBridgeAgentName, (agent) => {
    if (!agent) return;
    loadBridgeConfig(agent).catch(() => {});
    loadBridgeEvents(agent).catch(() => {});
  });

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    if (showNewThreadModal.value) {
      closeNewThreadModal();
      return;
    }
    if (drawerOpen.value) {
      drawerOpen.value = false;
    }
  }

  onMounted(async () => {
    restoreSession();
    restoreLocationState();
    applyTheme();
    await loadSessionConfig();
    selectedBridgeAgentName.value = currentAgentName() || "agent";
    await Promise.all([loadPresence(), loadThreads(), refreshBridgeSurface()]);
    if (currentThreadId.value) {
      await loadThread(currentThreadId.value);
    } else if (filteredThreads.value[0]) {
      await selectThread(filteredThreads.value[0].id, targetMessageId.value);
    }
    await Promise.all([heartbeatPresence(), heartbeatBrowserHost(), consumeBrowserDeliveries()]);
    heartbeatTimer = window.setInterval(() => {
      Promise.all([heartbeatPresence(), heartbeatBrowserHost()]).catch(() => {});
    }, 15000);
    bridgePollTimer = window.setInterval(() => {
      refreshBridgeSurface().catch(() => {});
    }, 10000);
    connectWebSocket();
    window.addEventListener("keydown", handleWindowKeydown);
  });

  onBeforeUnmount(() => {
    if (heartbeatTimer) window.clearInterval(heartbeatTimer);
    if (bridgePollTimer) window.clearInterval(bridgePollTimer);
    socket?.close();
    window.removeEventListener("keydown", handleWindowKeydown);
  });

  return {
    agentAvatar,
    agentName,
    agentToken,
    branchFilter,
    browserNotifications,
    bridgeConfig,
    bridgeConfigDraft,
    bridgeEvents,
    bridgeStatuses,
    closeNewThreadModal,
    connectionStatus,
    createThread,
    currentThread,
    currentThreadContext,
    currentThreadDetail,
    currentThreadId,
    currentView,
    defaultAvatarForAgent,
    decisionLens,
    decisionLensSummary,
    decisionLensOptions,
    drawerArtifacts,
    drawerOpen,
    drawerTab,
    dismissBrowserNotification,
    filteredThreads,
    filtersExpanded,
    lensEmptyCopy,
    lensMessages,
    followUpContext,
    jumpToMilestone,
    loadThreads,
    messageForm,
    newThreadForm,
    openBrowserNotification,
    openFollowUp,
    openNewThreadModal,
    presence,
    relativeTime,
    repoFilter,
    resetMessageForm,
    resolveThread,
    saveBridgeConfig,
    searchQuery,
    selectedBridgeAgentName,
    setAgentAvatar,
    setAgentName,
    setAgentToken,
    selectThread,
    sendMessage,
    showNewThreadModal,
    targetMessageId,
    themePreference,
    timelineMilestones,
    toggleTheme,
    topPresence,
    unread,
    workflowSignal,
    messageIntentChips,
    knownAgentHandles,
  };
}
