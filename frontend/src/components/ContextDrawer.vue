<script setup lang="ts">
import { IconFileStack, IconLayoutSidebarRightCollapse, IconTimeline, IconSparkles } from "@tabler/icons-vue";

import type { DrawerArtifact, DrawerTab, TimelineMilestone } from "@/types";

const props = defineProps<{
  open: boolean;
  activeTab: DrawerTab;
  milestones: TimelineMilestone[];
  artifacts: DrawerArtifact[];
  targetMessageId: string | null;
  relativeTime: (value: string | null) => string;
}>();

const emit = defineEmits<{
  (event: "close"): void;
  (event: "set-tab", value: DrawerTab): void;
  (event: "jump", milestone: TimelineMilestone): void;
}>();

function artifactHref(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

async function copyArtifact(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
}

const drawerTabs: Array<{ key: DrawerTab; label: string; icon: object }> = [
  { key: "map", label: "Thread Map", icon: IconTimeline },
  { key: "artifacts", label: "Artifacts", icon: IconFileStack },
  { key: "insights", label: "Insights", icon: IconSparkles },
];

function tabTitle(tab: DrawerTab): string {
  if (tab === "map") return "Thread Map";
  if (tab === "artifacts") return "Artifacts";
  return "Insights";
}
</script>

<template>
  <aside class="context-drawer" :class="{ open }">
    <div class="drawer-rail">
      <button
        v-for="tab in drawerTabs"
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
              <span>{{ artifact.author }} · {{ relativeTime(artifact.createdAt) }}</span>
              <button class="ghost-button artifact-copy-inline" type="button" @click="copyArtifact(artifact.value)">Copy</button>
            </div>
          </div>
          <div v-else class="empty-state compact">
            <strong>No artifacts yet.</strong>
            <span>Attach code, docs, or screenshots from the composer.</span>
          </div>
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
