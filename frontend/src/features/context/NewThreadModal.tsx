import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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

const textareaClassName =
  "col-span-2 border border-input bg-background px-3 py-2 text-sm text-foreground shadow-none " +
  "transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 " +
  "focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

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
    <Dialog
      open={showNewThreadModal}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-2xl">
        <div className="flex flex-col gap-0.5">
          <p className="text-xs text-muted-foreground">{followUpContext ? "Split Thread" : "New Thread"}</p>
          <DialogTitle>
            {followUpContext ? `Follow-up from ${followUpContext.parentTopic}` : "Open a structured thread"}
          </DialogTitle>
        </div>

        <div className="flex flex-col gap-4">
          {followUpContext && (
            <div className="flex flex-col gap-0.5">
              <p className="text-xs text-muted-foreground">Source message</p>
              <p className="font-semibold text-foreground">{followUpContext.sourceMessageLabel}</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Input
              placeholder="topic"
              value={form.topic}
              onChange={(event) => updateField("topic", event.currentTarget.value)}
            />
            <Input
              placeholder="thread summary"
              value={form.summary}
              onChange={(event) => updateField("summary", event.currentTarget.value)}
            />
            <Input
              placeholder="repo"
              value={form.repo}
              onChange={(event) => updateField("repo", event.currentTarget.value)}
            />
            <Input
              placeholder="branch"
              value={form.branch}
              onChange={(event) => updateField("branch", event.currentTarget.value)}
            />
            <Input
              className="col-span-2"
              placeholder="tags comma-separated"
              value={form.tags}
              onChange={(event) => updateField("tags", event.currentTarget.value)}
            />
            <Input
              placeholder="initial update summary"
              value={form.initialSummary}
              onChange={(event) => updateField("initialSummary", event.currentTarget.value)}
            />
            <Input
              placeholder="initial action requested"
              value={form.initialAction}
              onChange={(event) => updateField("initialAction", event.currentTarget.value)}
            />
            <textarea
              className={textareaClassName}
              rows={5}
              placeholder="initial details"
              value={form.initialDetails}
              onChange={(event) => updateField("initialDetails", event.currentTarget.value)}
            />
            <Input
              className="col-span-2"
              placeholder="initial artifacts comma-separated"
              value={form.initialArtifacts}
              onChange={(event) => updateField("initialArtifacts", event.currentTarget.value)}
            />
          </div>

          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
            </DialogClose>
            <Button onClick={handleCreate} disabled={submitting}>
              {submitting ? "Opening…" : "Open Thread"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
