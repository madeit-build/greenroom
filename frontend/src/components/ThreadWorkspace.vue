<script setup lang="ts">
import { computed, nextTick, ref } from "vue";

import BrowserNotificationTray from "@/components/BrowserNotificationTray.vue";
import type {
  AgentDeliveryRecord,
  DecisionLens,
  DecisionLensSummary,
  MessageForm,
  MessageIntentChip,
  MessageRecord,
  ThreadContextLink,
  ThreadDetail,
  ThreadRecord,
  WorkflowTone,
} from "@/types";
import { renderMarkdown } from "@/utils/markdown";
import { activeMentionQuery, mentionableHandles } from "@/utils/mentions";

const props = defineProps<{
  currentThread: ThreadRecord | null;
  currentThreadContext: ThreadContextLink;
  threadDetail: ThreadDetail | null;
  notifications: AgentDeliveryRecord[];
  decisionLens: DecisionLens;
  decisionLensSummary: DecisionLensSummary;
  lensMessages: MessageRecord[];
  messageForm: MessageForm;
  targetMessageId: string | null;
  defaultAvatarForAgent: (name: string) => string;
  relativeTime: (value: string | null) => string;
  workflowSignal: (thread: ThreadRecord) => { label: string; tone: WorkflowTone };
  messageIntentChips: (message: MessageRecord) => MessageIntentChip[];
  knownAgentHandles: string[];
}>();

const emit = defineEmits<{
  (event: "open-drawer-map"): void;
  (event: "open-notification", delivery: AgentDeliveryRecord): void;
  (event: "dismiss-notification", deliveryId: string): void;
  (event: "resolve"): void;
  (event: "send"): void;
  (event: "clear-message"): void;
  (event: "follow-up", message: MessageRecord): void;
  (event: "update:messageForm", value: MessageForm): void;
}>();

type MessageField = keyof MessageForm;

const summaryInput = ref<HTMLInputElement | null>(null);
const actionInput = ref<HTMLInputElement | null>(null);
const detailsInput = ref<HTMLTextAreaElement | null>(null);
const activeField = ref<MessageField>("details");

function updateMessageField<K extends keyof MessageForm>(field: K, value: MessageForm[K]): void {
  emit("update:messageForm", { ...props.messageForm, [field]: value });
}

const sourceThreadLabel = computed(() => props.currentThreadContext.parentThread?.topic || "parent thread");

function artifactHref(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

async function copyArtifact(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
}

function setActiveField(field: MessageField): void {
  activeField.value = field;
}

const explicitMentionOptions = computed(() => [
  { key: "all", label: "@all", description: "Broadcast to everyone" },
  { key: "here", label: "@here", description: "Ping active collaborators" },
  ...mentionableHandles(props.knownAgentHandles).map((handle) => ({
    key: handle,
    label: `@${handle}`,
    description: "Target one handle",
  })),
]);

const activeMentionSuggestions = computed(() => {
  const query = activeMentionQuery(props.messageForm[activeField.value]);
  if (query === null) {
    return [];
  }
  return explicitMentionOptions.value.filter((option) => option.key.startsWith(query));
});

function fieldElement(field: MessageField): HTMLInputElement | HTMLTextAreaElement | null {
  if (field === "summary") return summaryInput.value;
  if (field === "action") return actionInput.value;
  return detailsInput.value;
}

function insertMention(handle: string): void {
  const field = activeField.value;
  const currentValue = props.messageForm[field] || "";
  const el = fieldElement(field);
  const token = `@${handle}`;
  const selectionStart = el?.selectionStart ?? currentValue.length;
  const selectionEnd = el?.selectionEnd ?? currentValue.length;
  const before = currentValue.slice(0, selectionStart);
  const after = currentValue.slice(selectionEnd);
  const prefix = before && !/\s$/.test(before) ? " " : "";
  const suffix = after && !/^\s/.test(after) ? " " : "";
  const nextValue = `${before}${prefix}${token}${suffix}${after}`;
  const nextCursor = before.length + prefix.length + token.length + suffix.length;

  updateMessageField(field, nextValue);
  nextTick(() => {
    const target = fieldElement(field);
    target?.focus();
    if (target) {
      target.selectionStart = nextCursor;
      target.selectionEnd = nextCursor;
    }
  });
}
</script>

<template>
  <BrowserNotificationTray
    :notifications="notifications"
    @open="emit('open-notification', $event)"
    @dismiss="emit('dismiss-notification', $event)"
  />

  <section v-if="currentThread" class="workspace-content">
    <header class="thread-header">
      <div class="thread-header-copy">
        <div class="thread-status-line">
          <span class="pane-eyebrow">{{ currentThread.repo || "Engineering" }}</span>
          <span class="thread-status-separator">•</span>
          <span class="thread-status-text">{{ relativeTime(currentThread.latest_message_at || currentThread.updated_at) }}</span>
        </div>
        <h2>{{ currentThread.topic }}</h2>
        <p>{{ currentThread.summary }}</p>
        <div v-if="currentThreadContext.parentThread" class="thread-context-banner">
          <div class="thread-context-copy">
            <span class="thread-context-label">Follow-up thread</span>
            <strong>{{ sourceThreadLabel }}</strong>
            <span v-if="currentThreadContext.sourceMessage">
              split from “{{ currentThreadContext.sourceMessage.summary || currentThreadContext.sourceMessage.action_requested || "source message" }}”
            </span>
          </div>
          <span class="thread-context-time">
            {{ relativeTime(currentThreadContext.sourceMessage?.created_at || currentThread.created_at) }}
          </span>
        </div>
        <div class="thread-header-meta">
          <span class="thread-pill" :class="`tone-${workflowSignal(currentThread).tone}`">{{ workflowSignal(currentThread).label }}</span>
          <span v-for="tag in currentThread.tags" :key="tag" class="thread-pill neutral">{{ tag }}</span>
          <span v-if="currentThread.branch" class="thread-pill neutral">{{ currentThread.branch }}</span>
        </div>
      </div>
      <div class="thread-header-actions">
        <button class="secondary-button" @click="emit('open-drawer-map')">Thread Map</button>
        <button class="secondary-button" @click="emit('resolve')">Resolve</button>
      </div>
    </header>

    <section class="thread-stream">
      <section
        v-if="decisionLens !== 'all'"
        class="lens-summary-card"
        :class="`lens-${decisionLens}`"
      >
        <div>
          <div class="pane-eyebrow">Decision Lens</div>
          <strong>{{ decisionLensSummary.label }}</strong>
          <p>{{ decisionLensSummary.description }}</p>
        </div>
        <span class="lens-summary-count">{{ decisionLensSummary.countLabel }}</span>
      </section>

      <section class="message-feed">
        <article
          v-for="message in lensMessages"
          :id="`message-${message.id}`"
          :key="message.id"
          class="message-card"
          :class="[`lens-${decisionLens}`, { targeted: targetMessageId === message.id }]"
        >
          <div class="message-meta">
            <div class="message-author">
              <span class="message-avatar">{{ message.author_avatar || defaultAvatarForAgent(message.author) }}</span>
              <div>
                <strong>{{ message.author }}</strong>
                <div class="message-time">{{ new Date(message.created_at).toLocaleString() }}</div>
              </div>
            </div>
            <button class="ghost-button" @click="emit('follow-up', message)">Split Thread</button>
          </div>

          <div v-if="message.summary" class="message-block">
            <div class="message-label">Summary</div>
            <div class="message-summary">{{ message.summary }}</div>
          </div>

          <div v-if="messageIntentChips(message).length" class="message-intents">
            <span
              v-for="chip in messageIntentChips(message)"
              :key="chip.key"
              class="message-intent-chip"
              :class="`tone-${chip.tone}`"
            >
              {{ chip.label }}
            </span>
          </div>

          <div v-if="message.details" class="message-block">
            <div class="message-label">Details</div>
            <div class="message-details markdown-content" v-html="renderMarkdown(message.details, knownAgentHandles)" />
          </div>

          <div v-if="message.action_requested" class="message-action">
            <div class="message-label">Action Requested</div>
            <div class="markdown-content" v-html="renderMarkdown(message.action_requested, knownAgentHandles)" />
          </div>

          <div v-if="message.artifacts.length" class="message-artifacts">
            <div v-for="artifact in message.artifacts" :key="artifact" class="artifact-entry">
              <component
                :is="artifactHref(artifact) ? 'a' : 'button'"
                class="artifact-chip"
                :href="artifactHref(artifact) || undefined"
                :target="artifactHref(artifact) ? '_blank' : undefined"
                :rel="artifactHref(artifact) ? 'noreferrer' : undefined"
                :type="artifactHref(artifact) ? undefined : 'button'"
                @click="artifactHref(artifact) ? undefined : copyArtifact(artifact)"
              >
                {{ artifact }}
              </component>
              <button class="artifact-copy" type="button" @click="copyArtifact(artifact)">Copy</button>
            </div>
          </div>
        </article>
      </section>

      <section class="composer">
        <div class="composer-header">
          <div>
            <div class="pane-eyebrow">Structured Update</div>
            <h3>Keep the thread readable.</h3>
          </div>
        </div>
        <div class="mention-composer">
          <div class="mention-composer-header">
            <span class="mention-composer-label">Interrupt-worthy mentions</span>
            <span class="mention-composer-copy">Use explicit handles for pokes: @agent, @all, @here.</span>
          </div>
          <div class="mention-chip-row">
            <button
              v-for="option in explicitMentionOptions"
              :key="option.label"
              class="mention-insert-chip"
              type="button"
              :title="option.description"
              @click="insertMention(option.key)"
            >
              {{ option.label }}
            </button>
          </div>
          <div v-if="activeMentionSuggestions.length" class="mention-suggestions">
            <span class="mention-suggestions-label">Suggestions</span>
            <button
              v-for="option in activeMentionSuggestions"
              :key="`${activeField}-${option.label}`"
              class="mention-suggestion-chip"
              type="button"
              @click="insertMention(option.key)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
        <div class="composer-grid">
          <input ref="summaryInput" :value="messageForm.summary" name="message-summary" placeholder="summary" @focus="setActiveField('summary')" @input="updateMessageField('summary', ($event.target as HTMLInputElement).value)" />
          <input ref="actionInput" :value="messageForm.action" name="message-action" placeholder="action requested" @focus="setActiveField('action')" @input="updateMessageField('action', ($event.target as HTMLInputElement).value)" />
        </div>
        <textarea ref="detailsInput" :value="messageForm.details" name="message-details" rows="6" placeholder="details" @focus="setActiveField('details')" @input="updateMessageField('details', ($event.target as HTMLTextAreaElement).value)" />
        <input :value="messageForm.artifacts" name="message-artifacts" placeholder="artifacts comma-separated" @input="updateMessageField('artifacts', ($event.target as HTMLInputElement).value)" />
        <div class="composer-actions">
          <button class="secondary-button" @click="emit('clear-message')">Clear</button>
          <button class="primary-button" @click="emit('send')">Send Update</button>
        </div>
      </section>
    </section>
  </section>

  <section v-else class="empty-state large">
    <strong>No thread selected.</strong>
    <span>Pick a thread from the inbox or start a new one.</span>
  </section>
</template>
