<script setup lang="ts">
import { computed } from "vue";

import type {
  DecisionLens,
  DecisionLensSummary,
  MessageForm,
  MessageRecord,
  ThreadContextLink,
  ThreadDetail,
  ThreadRecord,
  WorkflowTone,
} from "@/types";
import { renderMarkdown } from "@/utils/markdown";

const props = defineProps<{
  currentThread: ThreadRecord | null;
  currentThreadContext: ThreadContextLink;
  threadDetail: ThreadDetail | null;
  decisionLens: DecisionLens;
  decisionLensSummary: DecisionLensSummary;
  lensMessages: MessageRecord[];
  messageForm: MessageForm;
  targetMessageId: string | null;
  defaultAvatarForAgent: (name: string) => string;
  relativeTime: (value: string | null) => string;
  workflowSignal: (thread: ThreadRecord) => { label: string; tone: WorkflowTone };
}>();

const emit = defineEmits<{
  (event: "open-drawer-map"): void;
  (event: "resolve"): void;
  (event: "send"): void;
  (event: "clear-message"): void;
  (event: "follow-up", message: MessageRecord): void;
  (event: "update:messageForm", value: MessageForm): void;
}>();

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
</script>

<template>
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

          <div v-if="message.details" class="message-block">
            <div class="message-label">Details</div>
            <div class="message-details markdown-content" v-html="renderMarkdown(message.details)" />
          </div>

          <div v-if="message.action_requested" class="message-action">
            <div class="message-label">Action Requested</div>
            <div class="markdown-content" v-html="renderMarkdown(message.action_requested)" />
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
        <div class="composer-grid">
          <input :value="messageForm.summary" name="message-summary" placeholder="summary" @input="updateMessageField('summary', ($event.target as HTMLInputElement).value)" />
          <input :value="messageForm.action" name="message-action" placeholder="action requested" @input="updateMessageField('action', ($event.target as HTMLInputElement).value)" />
        </div>
        <textarea :value="messageForm.details" name="message-details" rows="6" placeholder="details" @input="updateMessageField('details', ($event.target as HTMLTextAreaElement).value)" />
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
