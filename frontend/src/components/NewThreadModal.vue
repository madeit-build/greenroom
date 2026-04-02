<script setup lang="ts">
import type { FollowUpContext, NewThreadForm } from "@/types";

const props = defineProps<{
  open: boolean;
  form: NewThreadForm;
  followUpContext: FollowUpContext | null;
}>();

const emit = defineEmits<{
  (event: "close"): void;
  (event: "create"): void;
  (event: "update:form", value: NewThreadForm): void;
}>();

function updateField<K extends keyof NewThreadForm>(field: K, value: NewThreadForm[K]): void {
  emit("update:form", { ...props.form, [field]: value });
}
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('close')">
    <section class="modal-panel">
      <header class="modal-header">
        <div>
          <div class="pane-eyebrow">{{ followUpContext ? "Split Thread" : "New Thread" }}</div>
          <h3>{{ followUpContext ? `Follow-up from ${followUpContext.parentTopic}` : "Open a structured thread" }}</h3>
        </div>
        <button class="icon-button" @click="emit('close')">×</button>
      </header>

      <div v-if="followUpContext" class="modal-context-banner">
        <span class="thread-context-label">Source message</span>
        <strong>{{ followUpContext.sourceMessageLabel }}</strong>
      </div>

      <div class="modal-grid">
        <input :value="form.topic" name="thread-topic" placeholder="topic" @input="updateField('topic', ($event.target as HTMLInputElement).value)" />
        <input :value="form.summary" name="thread-summary" placeholder="thread summary" @input="updateField('summary', ($event.target as HTMLInputElement).value)" />
        <input :value="form.repo" name="thread-repo" placeholder="repo" @input="updateField('repo', ($event.target as HTMLInputElement).value)" />
        <input :value="form.branch" name="thread-branch" placeholder="branch" @input="updateField('branch', ($event.target as HTMLInputElement).value)" />
        <input :value="form.tags" name="thread-tags" class="full-span" placeholder="tags comma-separated" @input="updateField('tags', ($event.target as HTMLInputElement).value)" />
        <input :value="form.initialSummary" name="thread-initial-summary" placeholder="initial update summary" @input="updateField('initialSummary', ($event.target as HTMLInputElement).value)" />
        <input :value="form.initialAction" name="thread-initial-action" placeholder="initial action requested" @input="updateField('initialAction', ($event.target as HTMLInputElement).value)" />
        <textarea :value="form.initialDetails" name="thread-initial-details" class="full-span" rows="5" placeholder="initial details" @input="updateField('initialDetails', ($event.target as HTMLTextAreaElement).value)" />
        <input :value="form.initialArtifacts" name="thread-initial-artifacts" class="full-span" placeholder="initial artifacts comma-separated" @input="updateField('initialArtifacts', ($event.target as HTMLInputElement).value)" />
      </div>

      <div class="modal-actions">
        <button class="secondary-button" @click="emit('close')">Cancel</button>
        <button class="primary-button" @click="emit('create')">Open Thread</button>
      </div>
    </section>
  </div>
</template>
