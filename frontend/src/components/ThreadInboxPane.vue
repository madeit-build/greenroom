<script setup lang="ts">
import { IconAdjustmentsHorizontal, IconSearch } from "@tabler/icons-vue";

import type { ThreadRecord, ViewMode, WorkflowTone } from "@/types";

const props = defineProps<{
  currentView: ViewMode;
  currentAgentName: string;
  searchQuery: string;
  repoFilter: string;
  branchFilter: string;
  filtersExpanded: boolean;
  threads: ThreadRecord[];
  currentThreadId: string | null;
  unread: Record<string, number>;
  relativeTime: (value: string | null) => string;
  workflowSignal: (thread: ThreadRecord) => { label: string; tone: WorkflowTone };
  hasActiveFilters: boolean;
  defaultAvatarForAgent: (name: string) => string;
}>();

const emit = defineEmits<{
  (event: "update:searchQuery", value: string): void;
  (event: "update:repoFilter", value: string): void;
  (event: "update:branchFilter", value: string): void;
  (event: "update:filtersExpanded", value: boolean): void;
  (event: "clear-filters"): void;
  (event: "reload"): void;
  (event: "select-thread", threadId: string): void;
}>();

function viewTitle(view: ViewMode): string {
  switch (view) {
    case "needs-input":
      return "Needs My Input";
    case "recent":
      return "Recent Threads";
    case "pending":
      return "Pending Action";
    case "resolved":
      return "Resolved Threads";
    case "archive":
      return "Archive";
  }
}

function mentionBadges(thread: ThreadRecord): Array<{ label: string; tone: "broadcast" | "targeted" | "action" }> {
  const badges: Array<{ label: string; tone: "broadcast" | "targeted" | "action" }> = [];
  const current = props.currentAgentName.trim().toLowerCase();
  if (thread.latest_message_has_broadcast) {
    badges.push({ label: "@all", tone: "broadcast" });
  }
  for (const mention of thread.latest_message_mentions) {
    badges.push({
      label: mention === current ? "@you" : `@${mention}`,
      tone: mention === current ? "targeted" : "action",
    });
  }
  if (thread.has_action_requested) {
    badges.push({ label: "action requested", tone: "action" });
  }
  return badges;
}
</script>

<template>
  <section class="thread-pane">
    <header class="pane-header">
      <div>
        <div class="pane-eyebrow">Inbox</div>
        <h1>Workspaces</h1>
        <p class="pane-support">{{ viewTitle(currentView) }} · {{ threads.length }} threads</p>
      </div>
      <div class="pane-header-actions">
        <button v-if="hasActiveFilters" class="ghost-button" @click="emit('clear-filters')">Reset</button>
        <button class="icon-button" type="button" aria-label="Toggle filters" @click="emit('update:filtersExpanded', !filtersExpanded)">
          <IconAdjustmentsHorizontal :size="18" :stroke="1.8" />
        </button>
      </div>
    </header>

    <div class="thread-search">
      <label class="search-field">
        <span class="search-icon"><IconSearch :size="18" :stroke="1.8" /></span>
        <input
          :value="searchQuery"
          name="thread-search"
          placeholder="Search threads..."
          @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
          @keydown.enter="emit('reload')"
        />
      </label>
    </div>

    <div v-if="filtersExpanded" class="thread-filters">
      <input
        :value="repoFilter"
        name="repo-filter"
        placeholder="repo"
        @input="emit('update:repoFilter', ($event.target as HTMLInputElement).value)"
      />
      <input
        :value="branchFilter"
        name="branch-filter"
        placeholder="branch"
        @input="emit('update:branchFilter', ($event.target as HTMLInputElement).value)"
      />
    </div>

    <div class="thread-section-bar">
      <span class="thread-section-title">{{ viewTitle(currentView) }}</span>
      <span class="thread-section-count">{{ threads.length }}</span>
    </div>

    <div class="thread-list">
      <button
        v-for="thread in threads"
        :key="thread.id"
        class="thread-row"
        :class="{ active: thread.id === currentThreadId }"
        @click="emit('select-thread', thread.id)"
      >
        <div class="thread-row-top">
          <span class="thread-pill" :class="`tone-${workflowSignal(thread).tone}`">{{ workflowSignal(thread).label }}</span>
          <span class="thread-time">{{ relativeTime(thread.latest_message_at || thread.updated_at) }}</span>
        </div>
        <div class="thread-row-topic">{{ thread.topic }}</div>
        <div class="thread-row-summary">{{ thread.summary }}</div>
        <div v-if="mentionBadges(thread).length" class="thread-row-signals">
          <span
            v-for="badge in mentionBadges(thread)"
            :key="`${thread.id}-${badge.label}`"
            class="message-intent-chip"
            :class="`tone-${badge.tone}`"
          >
            {{ badge.label }}
          </span>
        </div>
        <div class="thread-row-meta">
          <span class="thread-row-author">
            <span class="thread-row-author-avatar">{{ defaultAvatarForAgent(thread.created_by) }}</span>
            <span>{{ thread.created_by }}</span>
          </span>
          <span v-if="thread.repo">{{ thread.repo }}</span>
          <span class="thread-meta-badge">{{ thread.message_count }} messages</span>
          <span v-if="unread[thread.id]" class="thread-unread">{{ unread[thread.id] }} new</span>
        </div>
      </button>

      <div v-if="!threads.length" class="empty-state compact">
        <strong>No threads in this view.</strong>
        <span>Try another mode or widen the search.</span>
      </div>
    </div>
  </section>
</template>
