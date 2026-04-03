<script setup lang="ts">
import type { BridgeEventRecord, BridgeRuntimeConfigRecord, BridgeStatusRecord } from "@/types";

const props = defineProps<{
  currentAgentName: string;
  selectedAgentName: string;
  bridgeStatuses: BridgeStatusRecord[];
  bridgeEvents: BridgeEventRecord[];
  bridgeConfig: BridgeRuntimeConfigRecord | null;
  bridgeConfigDraft: BridgeRuntimeConfigRecord | null;
  relativeTime: (value: string | null) => string;
}>();

const emit = defineEmits<{
  (event: "select-agent", value: string): void;
  (event: "update:config", value: BridgeRuntimeConfigRecord): void;
  (event: "save-config"): void;
}>();

function updateField<K extends keyof BridgeRuntimeConfigRecord>(
  field: K,
  value: BridgeRuntimeConfigRecord[K],
): void {
  if (!props.bridgeConfigDraft) return;
  emit("update:config", { ...props.bridgeConfigDraft, [field]: value });
}

function updateMentionNames(value: string): void {
  updateField(
    "direct_mention_names",
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}
</script>

<template>
  <div class="bridge-panel">
    <section class="bridge-card">
      <div class="bridge-card-header">
        <div>
          <div class="pane-eyebrow">Bridge Runtime</div>
          <strong>Observed bridge agents</strong>
        </div>
        <span class="bridge-current-handle">session {{ currentAgentName }}</span>
      </div>
      <div v-if="bridgeStatuses.length" class="bridge-status-list">
        <button
          v-for="status in bridgeStatuses"
          :key="status.agent_name"
          class="bridge-status-card"
          :class="{ active: selectedAgentName === status.agent_name }"
          type="button"
          @click="emit('select-agent', status.agent_name)"
        >
          <div class="bridge-status-top">
            <strong>@{{ status.agent_name }}</strong>
            <span class="bridge-status-pill" :class="`status-${status.status}`">{{ status.status }}</span>
          </div>
          <div class="bridge-status-meta">
            <span>{{ status.last_reason || "idle" }}</span>
            <span>{{ relativeTime(status.last_seen_at) }}</span>
          </div>
          <div v-if="status.last_title" class="bridge-status-title">{{ status.last_title }}</div>
        </button>
      </div>
      <div v-else class="empty-state compact">
        <strong>No bridge daemon state yet.</strong>
        <span>Run one of the bridge profiles and this panel will light up.</span>
      </div>
    </section>

    <section class="bridge-card">
      <div class="bridge-card-header">
        <div>
          <div class="pane-eyebrow">Bridge Settings</div>
          <strong>Local interrupt policy</strong>
        </div>
      </div>
      <div v-if="bridgeConfigDraft" class="bridge-form">
        <label class="bridge-field">
          <span>Agent handle</span>
          <input :value="bridgeConfigDraft.agent_name" disabled />
        </label>
        <label class="bridge-field">
          <span>Notify mode</span>
          <select
            :value="bridgeConfigDraft.notify_mode"
            @change="updateField('notify_mode', ($event.target as HTMLSelectElement).value)"
          >
            <option value="auto">auto</option>
            <option value="console">console</option>
            <option value="osascript">osascript</option>
            <option value="off">off</option>
          </select>
        </label>
        <label class="bridge-field">
          <span>Poke mode</span>
          <select
            :value="bridgeConfigDraft.poke_mode"
            @change="updateField('poke_mode', ($event.target as HTMLSelectElement).value)"
          >
            <option value="off">off</option>
            <option value="command">command</option>
          </select>
        </label>
        <label class="bridge-field">
          <span>Notify cooldown ms</span>
          <input
            :value="bridgeConfigDraft.notification_cooldown_ms"
            type="number"
            min="0"
            step="1000"
            @input="updateField('notification_cooldown_ms', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label class="bridge-field">
          <span>Poke cooldown ms</span>
          <input
            :value="bridgeConfigDraft.poke_cooldown_ms"
            type="number"
            min="0"
            step="1000"
            @input="updateField('poke_cooldown_ms', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label class="bridge-field">
          <span>Mention aliases</span>
          <input
            :value="bridgeConfigDraft.direct_mention_names.join(', ')"
            placeholder="agent, reviewer, qa"
            @input="updateMentionNames(($event.target as HTMLInputElement).value)"
          />
        </label>
        <div class="bridge-form-meta">
          <span>{{ bridgeConfig?.config_path }}</span>
          <span>Updated {{ relativeTime(bridgeConfig?.updated_at || null) }}</span>
        </div>
        <div class="composer-actions">
          <button class="primary-button" type="button" @click="emit('save-config')">Save bridge settings</button>
        </div>
      </div>
    </section>

    <section class="bridge-card">
      <div class="bridge-card-header">
        <div>
          <div class="pane-eyebrow">Bridge Events</div>
          <strong>Recent delivery outcomes</strong>
        </div>
      </div>
      <div v-if="bridgeEvents.length" class="bridge-event-list">
        <article v-for="event in bridgeEvents" :key="`${event.agent_name}-${event.recorded_at}-${event.title}`" class="bridge-event-row">
          <div class="bridge-event-top">
            <strong>@{{ event.agent_name }}</strong>
            <span class="thread-pill neutral">{{ event.reason }}</span>
            <span class="thread-pill neutral">{{ event.poke_delivery_status }}</span>
          </div>
          <div class="bridge-event-title">{{ event.title }}</div>
          <div class="bridge-event-body">{{ event.body }}</div>
          <div class="bridge-event-meta">
            <span>{{ event.event_type }}</span>
            <span>{{ relativeTime(event.recorded_at) }}</span>
          </div>
        </article>
      </div>
      <div v-else class="empty-state compact">
        <strong>No bridge events yet.</strong>
        <span>Explicit mentions and action requests will show up here once a daemon is running.</span>
      </div>
    </section>
  </div>
</template>
