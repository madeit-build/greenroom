<script setup lang="ts">
import { IconAdjustmentsHorizontal, IconBellBolt, IconFileStack, IconLayoutSidebarRightCollapse, IconTimeline, IconSparkles } from "@tabler/icons-vue";

import BridgePanel from "@/components/BridgePanel.vue";
import type {
  BridgeEventRecord,
  BridgeRuntimeConfigRecord,
  BridgeStatusRecord,
  DecisionLens,
  DecisionLensOption,
  DrawerArtifact,
  DrawerTab,
  TimelineMilestone,
} from "@/types";

const props = defineProps<{
  open: boolean;
  activeTab: DrawerTab;
  currentAgentAvatar: string;
  decisionLens: DecisionLens;
  decisionLensOptions: DecisionLensOption[];
  lensEmptyCopy: string;
  milestones: TimelineMilestone[];
  artifacts: DrawerArtifact[];
  currentAgentName: string;
  currentAgentToken: string;
  selectedBridgeAgentName: string;
  bridgeStatuses: BridgeStatusRecord[];
  bridgeEvents: BridgeEventRecord[];
  bridgeConfig: BridgeRuntimeConfigRecord | null;
  bridgeConfigDraft: BridgeRuntimeConfigRecord | null;
  targetMessageId: string | null;
  relativeTime: (value: string | null) => string;
}>();

const emit = defineEmits<{
  (event: "close"): void;
  (event: "set-tab", value: DrawerTab): void;
  (event: "set-lens", value: DecisionLens): void;
  (event: "jump", milestone: TimelineMilestone): void;
  (event: "update:agentName", value: string): void;
  (event: "update:agentAvatar", value: string): void;
  (event: "update:agentToken", value: string): void;
  (event: "select-bridge-agent", value: string): void;
  (event: "update:bridgeConfig", value: BridgeRuntimeConfigRecord): void;
  (event: "save-bridge-config"): void;
}>();

function artifactHref(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

async function copyArtifact(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
}

const drawerTabs: Array<{ key: DrawerTab; label: string; icon: object }> = [
  { key: "map", label: "Thread Map", icon: IconTimeline },
  { key: "session", label: "Session", icon: IconAdjustmentsHorizontal },
  { key: "lenses", label: "Lenses", icon: IconAdjustmentsHorizontal },
  { key: "artifacts", label: "Artifacts", icon: IconFileStack },
  { key: "bridge", label: "Bridge", icon: IconBellBolt },
  { key: "insights", label: "Insights", icon: IconSparkles },
];

function tabTitle(tab: DrawerTab): string {
  if (tab === "map") return "Thread Map";
  if (tab === "session") return "Session";
  if (tab === "lenses") return "Decision Lenses";
  if (tab === "artifacts") return "Artifacts";
  if (tab === "bridge") return "Bridge";
  return "Insights";
}
</script>

<template>
  <aside class="context-drawer" :class="{ open }">
    <div class="drawer-rail">
      <div class="drawer-rail-group">
        <button
          v-for="tab in drawerTabs.slice(0, 1)"
          :key="tab.key"
          class="drawer-rail-button"
          :class="{ active: activeTab === tab.key }"
          @click="emit('set-tab', tab.key)"
        >
          <span class="drawer-rail-icon">
            <component :is="tab.icon" :size="18" :stroke="1.8" />
          </span>
          <span class="drawer-rail-label">{{ tab.label }}</span>
        </button>
      </div>

      <div class="drawer-rail-divider" />

      <div class="drawer-rail-group">
        <button
          v-for="tab in drawerTabs.slice(1)"
          :key="tab.key"
          class="drawer-rail-button"
          :class="{ active: activeTab === tab.key }"
          @click="emit('set-tab', tab.key)"
        >
          <span class="drawer-rail-icon">
            <component :is="tab.icon" :size="18" :stroke="1.8" />
          </span>
          <span class="drawer-rail-label">{{ tab.label }}</span>
        </button>
      </div>
    </div>

    <section v-if="open" class="drawer-panel">
      <header class="drawer-header">
        <div>
          <div class="pane-eyebrow">Context</div>
          <h3>{{ tabTitle(activeTab) }}</h3>
        </div>
        <button class="icon-button" type="button" aria-label="Close context panel" @click="emit('close')">
          <IconLayoutSidebarRightCollapse :size="18" :stroke="1.8" />
        </button>
      </header>

      <div class="drawer-content">
        <template v-if="activeTab === 'map'">
          <button
            v-for="milestone in milestones"
            :key="`${milestone.kind}-${milestone.at}-${milestone.targetMessageId || 'root'}`"
            class="timeline-item"
            :class="{ active: milestone.targetMessageId === targetMessageId }"
            @click="emit('jump', milestone)"
          >
            <div class="timeline-kind">{{ milestone.kind }}</div>
            <strong>{{ milestone.title }}</strong>
            <span>{{ milestone.copy }}</span>
            <small>{{ new Date(milestone.at).toLocaleString() }}</small>
          </button>
        </template>

        <template v-else-if="activeTab === 'session'">
          <div class="bridge-panel">
            <section class="bridge-card">
              <div class="bridge-card-header">
                <div>
                  <div class="pane-eyebrow">Session Identity</div>
                  <strong>Headers and presence identity</strong>
                </div>
                <span class="bridge-current-handle">@{{ currentAgentName || "agent" }}</span>
              </div>
              <div class="bridge-form">
                <label class="bridge-field">
                  <span>Agent name</span>
                  <input
                    :value="currentAgentName"
                    placeholder="dex"
                    @input="emit('update:agentName', ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <label class="bridge-field">
                  <span>Avatar</span>
                  <input
                    :value="currentAgentAvatar"
                    placeholder="DX"
                    @input="emit('update:agentAvatar', ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <label class="bridge-field">
                  <span>Auth token</span>
                  <input
                    :value="currentAgentToken"
                    type="password"
                    placeholder="optional"
                    @input="emit('update:agentToken', ($event.target as HTMLInputElement).value)"
                  />
                </label>
                <div class="bridge-form-meta">
                  <span>Used for API write headers and browser presence heartbeats.</span>
                </div>
              </div>
            </section>
          </div>
        </template>

        <template v-else-if="activeTab === 'lenses'">
          <div class="lens-drawer-copy">
            <strong>Read the thread through the signal you care about.</strong>
            <span>{{ lensEmptyCopy }}</span>
          </div>
          <div class="lens-drawer-list">
            <button
              v-for="lens in decisionLensOptions"
              :key="lens.key"
              class="lens-drawer-item"
              :class="{ active: decisionLens === lens.key }"
              type="button"
              @click="emit('set-lens', lens.key)"
            >
              <span>
                {{ lens.label }}
                <small v-if="lens.key === 'decisions'">Decision points first</small>
                <small v-else-if="lens.key === 'open-asks'">Unresolved asks first</small>
                <small v-else-if="lens.key === 'artifacts'">Reference-heavy messages</small>
                <small v-else-if="lens.key === 'handoffs'">Delegation and split moments</small>
                <small v-else>Full chronological thread</small>
              </span>
              <span class="lens-drawer-count">{{ lens.count }}</span>
            </button>
          </div>
        </template>

        <template v-else-if="activeTab === 'artifacts'">
          <div v-if="artifacts.length" class="artifact-list">
            <div v-for="artifact in artifacts" :key="`${artifact.value}-${artifact.createdAt}`" class="artifact-row">
              <component
                :is="artifactHref(artifact.value) ? 'a' : 'button'"
                class="artifact-link"
                :href="artifactHref(artifact.value) || undefined"
                :target="artifactHref(artifact.value) ? '_blank' : undefined"
                :rel="artifactHref(artifact.value) ? 'noreferrer' : undefined"
                :type="artifactHref(artifact.value) ? undefined : 'button'"
                @click="artifactHref(artifact.value) ? undefined : copyArtifact(artifact.value)"
              >
                {{ artifact.value }}
              </component>
              <div class="artifact-row-meta">
                <span>{{ artifact.author }} · {{ relativeTime(artifact.createdAt) }}</span>
                <button class="ghost-button artifact-copy-inline" type="button" @click="copyArtifact(artifact.value)">Copy</button>
              </div>
            </div>
          </div>
          <div v-else class="empty-state compact">
            <strong>No artifacts yet.</strong>
            <span>Attach code, docs, or screenshots from the composer.</span>
          </div>
        </template>

        <template v-else-if="activeTab === 'bridge'">
          <BridgePanel
            :current-agent-name="currentAgentName"
            :selected-agent-name="selectedBridgeAgentName"
            :bridge-statuses="bridgeStatuses"
            :bridge-events="bridgeEvents"
            :bridge-config="bridgeConfig"
            :bridge-config-draft="bridgeConfigDraft"
            :relative-time="relativeTime"
            @select-agent="emit('select-bridge-agent', $event)"
            @update:config="emit('update:bridgeConfig', $event)"
            @save-config="emit('save-bridge-config')"
          />
        </template>

        <template v-else>
          <div class="empty-state compact">
            <strong>Insights coming soon.</strong>
            <span>Leave room for future synthesis without crowding today’s work surface.</span>
          </div>
        </template>
      </div>
    </section>
  </aside>
</template>
