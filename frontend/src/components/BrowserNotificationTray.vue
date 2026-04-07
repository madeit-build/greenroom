<script setup lang="ts">
import type { AgentDeliveryRecord } from "@/types";

defineProps<{
  notifications: AgentDeliveryRecord[];
}>();

const emit = defineEmits<{
  (event: "open", delivery: AgentDeliveryRecord): void;
  (event: "dismiss", deliveryId: string): void;
}>();
</script>

<template>
  <section v-if="notifications.length" class="browser-notification-tray" aria-live="polite" aria-atomic="false">
    <article
      v-for="delivery in notifications"
      :key="delivery.id"
      class="browser-notification-card"
    >
      <div class="browser-notification-title">
        {{ delivery.summary || "New agent-collab delivery" }}
      </div>
      <div class="browser-notification-body">
        {{ delivery.details || delivery.action_requested || "Open the thread for context." }}
      </div>
      <div class="browser-notification-actions">
        <button class="secondary-button" type="button" @click="emit('dismiss', delivery.id)">
          Dismiss
        </button>
        <button class="primary-button" type="button" @click="emit('open', delivery)">
          {{ delivery.message_id ? "Open message" : "Open thread" }}
        </button>
      </div>
    </article>
  </section>
</template>
