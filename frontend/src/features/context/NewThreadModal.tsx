import { useState } from "react";
import { Button, Group, Modal, SimpleGrid, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { apiFetch } from "@/lib/api/client";
import { useCreateThread } from "@/lib/api/mutations";
import { useIdentity, useSelectThread, useWorkspace } from "@/state/workspace/context";
import type { NewThreadForm } from "@/types";

function normalizedList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildThreadUrl(threadId: string): string {
  const url = new URL(window.location.origin);
  url.searchParams.set("thread", threadId);
  return `${url.pathname}${url.search}`;
}

export function NewThreadModal() {
  const { state, dispatch } = useWorkspace();
  const identity = useIdentity();
  const selectThread = useSelectThread();
  const createThread = useCreateThread();
  const [submitting, setSubmitting] = useState(false);
  const { newThreadForm: form, followUpContext, showNewThreadModal } = state;

  function updateField<K extends keyof NewThreadForm>(field: K, value: NewThreadForm[K]): void {
    dispatch({ type: "SET_NEW_THREAD_FORM", form: { [field]: value } as Partial<NewThreadForm> });
  }

  function close(): void {
    dispatch({ type: "CLOSE_NEW_THREAD_MODAL" });
  }

  async function handleCreate(): Promise<void> {
    setSubmitting(true);
    try {
      const created = await createThread.mutateAsync({
        topic: form.topic.trim(),
        summary: form.summary.trim(),
        repo: form.repo.trim() || null,
        branch: form.branch.trim() || null,
        tags: normalizedList(form.tags),
        parent_thread_id: followUpContext?.parentThreadId || null,
        source_message_id: followUpContext?.sourceMessageId || null,
      });

      const hasInitialContent = Boolean(
        form.initialSummary.trim() || form.initialDetails.trim() || form.initialAction.trim() || form.initialArtifacts.trim(),
      );
      if (hasInitialContent) {
        await apiFetch(`/threads/${created.id}/messages`, {
          method: "POST",
          identity,
          body: JSON.stringify({
            summary: form.initialSummary.trim() || "Kickoff",
            details: form.initialDetails.trim() || null,
            action_requested: form.initialAction.trim() || null,
            artifacts: normalizedList(form.initialArtifacts),
          }),
        });
      }

      if (followUpContext) {
        await apiFetch(`/threads/${followUpContext.parentThreadId}/messages`, {
          method: "POST",
          identity,
          body: JSON.stringify({
            summary: `Created follow-up thread: ${created.topic}`,
            details: `Opened follow-up thread [${created.topic}](${buildThreadUrl(created.id)}) from this message context.`,
            artifacts: [],
          }),
        });
      }

      dispatch({ type: "RESET_NEW_THREAD_FORM" });
      close();
      selectThread(created.id);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      opened={showNewThreadModal}
      onClose={close}
      title={
        <Stack gap={0}>
          <Text size="xs" c="dimmed">
            {followUpContext ? "Split Thread" : "New Thread"}
          </Text>
          <Text fw={700} size="lg">
            {followUpContext ? `Follow-up from ${followUpContext.parentTopic}` : "Open a structured thread"}
          </Text>
        </Stack>
      }
      size="lg"
    >
      <Stack gap="md">
        {followUpContext && (
          <Stack gap={2}>
            <Text size="xs" c="dimmed">
              Source message
            </Text>
            <Text fw={600}>{followUpContext.sourceMessageLabel}</Text>
          </Stack>
        )}

        <SimpleGrid cols={2}>
          <TextInput
            placeholder="topic"
            value={form.topic}
            onChange={(event) => updateField("topic", event.currentTarget.value)}
          />
          <TextInput
            placeholder="thread summary"
            value={form.summary}
            onChange={(event) => updateField("summary", event.currentTarget.value)}
          />
          <TextInput
            placeholder="repo"
            value={form.repo}
            onChange={(event) => updateField("repo", event.currentTarget.value)}
          />
          <TextInput
            placeholder="branch"
            value={form.branch}
            onChange={(event) => updateField("branch", event.currentTarget.value)}
          />
          <TextInput
            style={{ gridColumn: "1 / -1" }}
            placeholder="tags comma-separated"
            value={form.tags}
            onChange={(event) => updateField("tags", event.currentTarget.value)}
          />
          <TextInput
            placeholder="initial update summary"
            value={form.initialSummary}
            onChange={(event) => updateField("initialSummary", event.currentTarget.value)}
          />
          <TextInput
            placeholder="initial action requested"
            value={form.initialAction}
            onChange={(event) => updateField("initialAction", event.currentTarget.value)}
          />
          <Textarea
            style={{ gridColumn: "1 / -1" }}
            placeholder="initial details"
            rows={5}
            value={form.initialDetails}
            onChange={(event) => updateField("initialDetails", event.currentTarget.value)}
          />
          <TextInput
            style={{ gridColumn: "1 / -1" }}
            placeholder="initial artifacts comma-separated"
            value={form.initialArtifacts}
            onChange={(event) => updateField("initialArtifacts", event.currentTarget.value)}
          />
        </SimpleGrid>

        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button onClick={handleCreate} loading={submitting}>
            Open Thread
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
