<script setup lang="ts">
import {
  IconArchive,
  IconCircleCheck,
  IconClockHour4,
  IconLayoutKanban,
  IconLayoutSidebarLeftCollapse,
  IconSettings,
  IconBolt,
} from "@tabler/icons-vue";

import type { ViewMode } from "@/types";

defineProps<{
  currentView: ViewMode;
}>();

const emit = defineEmits<{
  (event: "change-view", value: ViewMode): void;
  (event: "open-session"): void;
}>();

const items: Array<{ key: ViewMode; label: string; icon: object }> = [
  { key: "needs-input", label: "Needs Input", icon: IconBolt },
  { key: "recent", label: "Recent", icon: IconClockHour4 },
  { key: "pending", label: "Pending", icon: IconLayoutKanban },
  { key: "resolved", label: "Resolved", icon: IconCircleCheck },
  { key: "archive", label: "Archive", icon: IconArchive },
];
</script>

<template>
  <aside class="global-rail">
    <div class="global-brand">
      <button class="rail-logo" type="button" aria-label="Collapse navigation">
        <IconLayoutSidebarLeftCollapse :size="20" :stroke="1.8" />
      </button>
    </div>

    <nav class="global-nav">
      <button
        v-for="item in items"
        :key="item.key"
        class="global-nav-button"
        :class="{ active: currentView === item.key }"
        @click="emit('change-view', item.key)"
      >
        <span class="global-nav-icon">
          <component :is="item.icon" :size="20" :stroke="1.8" />
        </span>
        <span class="global-nav-label">{{ item.label }}</span>
      </button>
      <button class="global-nav-button muted" type="button" @click="emit('open-session')">
        <span class="global-nav-icon">
          <IconSettings :size="20" :stroke="1.8" />
        </span>
        <span class="global-nav-label">Settings</span>
      </button>
    </nav>
  </aside>
</template>
