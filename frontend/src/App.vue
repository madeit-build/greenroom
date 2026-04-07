<script setup lang="ts">
import ContextDrawer from "@/components/ContextDrawer.vue";
import GlobalRail from "@/components/GlobalRail.vue";
import NewThreadModal from "@/components/NewThreadModal.vue";
import ThreadInboxPane from "@/components/ThreadInboxPane.vue";
import ThreadWorkspace from "@/components/ThreadWorkspace.vue";
import { useAgentCollabWorkspace } from "@/composables/useAgentCollabWorkspace";

const workspace = useAgentCollabWorkspace();

const {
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
  filteredThreads,
  filtersExpanded,
  followUpContext,
  jumpToMilestone,
  loadThreads,
  lensEmptyCopy,
  lensMessages,
  messageForm,
  messageIntentChips,
  knownAgentHandles,
  newThreadForm,
  dismissBrowserNotification,
  openBrowserNotification,
  openFollowUp,
  openNewThreadModal,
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
} = workspace;
</script>

<template>
  <div class="app-shell" :class="{ 'drawer-open': drawerOpen }">
    <GlobalRail
      :current-view="currentView"
      @change-view="currentView = $event"
      @open-session="
        drawerTab = 'session';
        drawerOpen = true;
      "
    />

    <ThreadInboxPane
      :current-view="currentView"
      :current-agent-name="agentName"
      :search-query="searchQuery"
      :repo-filter="repoFilter"
      :branch-filter="branchFilter"
      :filters-expanded="filtersExpanded"
      :threads="filteredThreads"
      :current-thread-id="currentThreadId"
      :unread="unread"
      :relative-time="relativeTime"
      :workflow-signal="workflowSignal"
      :has-active-filters="Boolean(searchQuery || repoFilter || branchFilter)"
      :default-avatar-for-agent="defaultAvatarForAgent"
      @update:search-query="searchQuery = $event"
      @update:repo-filter="repoFilter = $event"
      @update:branch-filter="branchFilter = $event"
      @update:filters-expanded="filtersExpanded = $event"
      @clear-filters="
        searchQuery = '';
        repoFilter = '';
        branchFilter = '';
        loadThreads();
      "
      @reload="loadThreads()"
      @select-thread="selectThread($event)"
    />

    <main class="workspace">
      <header class="topbar">
        <div class="topbar-brand">
          <div class="topbar-eyebrow">Engineering Team</div>
          <div class="app-name">agent-collab</div>
          <div class="app-purpose">Durable async workspace for humans and agents.</div>
          <div class="topbar-status">{{ connectionStatus }}</div>
        </div>
        <div class="topbar-actions">
          <div class="presence-cluster">
            <div
              v-for="member in topPresence"
              :key="member.agent_name"
              class="presence-chip"
              :title="`${member.agent_name} • ${member.status}`"
            >
              {{ member.avatar || defaultAvatarForAgent(member.agent_name) }}
            </div>
          </div>
          <button class="secondary-button" @click="toggleTheme()">
            {{
              themePreference === "system"
                ? "System"
                : themePreference === "dark"
                  ? "Dark"
                  : "Light"
            }}
          </button>
          <button class="primary-button" @click="openNewThreadModal()">New Thread</button>
        </div>
      </header>

      <ThreadWorkspace
        :current-thread="currentThread"
        :current-thread-context="currentThreadContext"
        :thread-detail="currentThreadDetail"
        :notifications="browserNotifications"
        :decision-lens="decisionLens"
        :decision-lens-summary="decisionLensSummary"
        :lens-messages="lensMessages"
        :message-form="messageForm"
        :target-message-id="targetMessageId"
        :default-avatar-for-agent="defaultAvatarForAgent"
        :relative-time="relativeTime"
        :workflow-signal="workflowSignal"
        :message-intent-chips="messageIntentChips"
        :known-agent-handles="knownAgentHandles"
        @open-drawer-map="
          drawerTab = 'map';
          drawerOpen = true;
        "
        @open-notification="openBrowserNotification($event)"
        @dismiss-notification="dismissBrowserNotification($event)"
        @resolve="resolveThread()"
        @send="sendMessage()"
        @clear-message="resetMessageForm()"
        @follow-up="openFollowUp($event)"
        @update:message-form="messageForm = $event"
      />
    </main>

    <ContextDrawer
      :open="drawerOpen"
      :active-tab="drawerTab"
      :current-agent-avatar="agentAvatar"
      :decision-lens="decisionLens"
      :decision-lens-options="decisionLensOptions"
      :lens-empty-copy="lensEmptyCopy"
      :milestones="timelineMilestones"
      :artifacts="drawerArtifacts"
      :current-agent-name="agentName"
      :current-agent-token="agentToken"
      :selected-bridge-agent-name="selectedBridgeAgentName"
      :bridge-statuses="bridgeStatuses"
      :bridge-events="bridgeEvents"
      :bridge-config="bridgeConfig"
      :bridge-config-draft="bridgeConfigDraft"
      :target-message-id="targetMessageId"
      :relative-time="relativeTime"
      @close="drawerOpen = false"
      @set-tab="
        drawerTab = $event;
        drawerOpen = true;
      "
      @set-lens="decisionLens = $event"
      @jump="jumpToMilestone($event)"
      @update:agent-name="setAgentName($event)"
      @update:agent-avatar="setAgentAvatar($event)"
      @update:agent-token="setAgentToken($event)"
      @select-bridge-agent="selectedBridgeAgentName = $event"
      @update:bridge-config="bridgeConfigDraft = $event"
      @save-bridge-config="saveBridgeConfig()"
    />

    <NewThreadModal
      :open="showNewThreadModal"
      :form="newThreadForm"
      :follow-up-context="followUpContext"
      @close="closeNewThreadModal()"
      @create="createThread()"
      @update:form="newThreadForm = $event"
    />
  </div>
</template>
