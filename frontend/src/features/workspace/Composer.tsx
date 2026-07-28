import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MessageForm } from "@/types";
import { activeMentionQuery, mentionableHandles } from "@/lib/mentions";
import { useSendMessage } from "@/lib/api/mutations";
import { useWorkspace } from "@/state/workspace/context";
import { normalizedArtifacts } from "./selectors";

export interface ComposerProps {
  threadId: string;
  knownAgentHandles: string[];
  threadDecided?: boolean;
}

type MessageField = keyof MessageForm;

interface MentionOption {
  key: string;
  label: string;
  description: string;
}

function buildMentionOptions(knownAgentHandles: string[]): MentionOption[] {
  return [
    { key: "all", label: "@all", description: "Broadcast to everyone" },
    { key: "here", label: "@here", description: "Ping active collaborators" },
    ...mentionableHandles(knownAgentHandles).map((handle) => ({
      key: handle,
      label: `@${handle}`,
      description: "Target one handle",
    })),
  ];
}

export function Composer({ threadId, knownAgentHandles, threadDecided = false }: ComposerProps) {
  const { state, dispatch } = useWorkspace();
  const { messageForm } = state;
  const sendMessage = useSendMessage(threadId);

  const summaryRef = useRef<HTMLInputElement | null>(null);
  const actionRef = useRef<HTMLInputElement | null>(null);
  const detailsRef = useRef<HTMLTextAreaElement | null>(null);
  const [activeField, setActiveField] = useState<MessageField>("details");
  const pendingSelectionRef = useRef<{ field: MessageField; cursor: number } | null>(null);

  useEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    const target = fieldElement(pending.field);
    if (target) {
      target.focus();
      target.selectionStart = pending.cursor;
      target.selectionEnd = pending.cursor;
    }
    pendingSelectionRef.current = null;
  });

  function fieldElement(field: MessageField): HTMLInputElement | HTMLTextAreaElement | null {
    if (field === "summary") return summaryRef.current;
    if (field === "action") return actionRef.current;
    if (field === "details") return detailsRef.current;
    return null;
  }

  function updateField<K extends MessageField>(field: K, value: MessageForm[K]): void {
    dispatch({ type: "SET_MESSAGE_FORM", form: { [field]: value } });
  }

  const mentionOptions = buildMentionOptions(knownAgentHandles);
  const activeQuery = activeMentionQuery(messageForm[activeField] || "");
  const activeSuggestions = activeQuery === null
    ? []
    : mentionOptions.filter((option) => option.key.startsWith(activeQuery));

  function insertMention(handle: string): void {
    const field = activeField;
    const currentValue = messageForm[field] || "";
    const el = fieldElement(field);
    const token = `@${handle}`;
    const selectionStart = el?.selectionStart ?? currentValue.length;
    const selectionEnd = el?.selectionEnd ?? currentValue.length;
    const before = currentValue.slice(0, selectionStart ?? currentValue.length);
    const after = currentValue.slice(selectionEnd ?? currentValue.length);
    const prefix = before && !/\s$/.test(before) ? " " : "";
    const suffix = after && !/^\s/.test(after) ? " " : "";
    const nextValue = `${before}${prefix}${token}${suffix}${after}`;
    const nextCursor = before.length + prefix.length + token.length + suffix.length;

    updateField(field, nextValue);
    pendingSelectionRef.current = { field, cursor: nextCursor };
  }

  function handleSend(): void {
    sendMessage.mutate(
      {
        summary: messageForm.summary.trim() || null,
        details: messageForm.details.trim() || null,
        action_requested: messageForm.action.trim() || null,
        artifacts: normalizedArtifacts(messageForm.artifacts),
      },
      { onSuccess: () => dispatch({ type: "RESET_MESSAGE_FORM" }) },
    );
  }

  function handleClear(): void {
    dispatch({ type: "RESET_MESSAGE_FORM" });
  }

  if (threadDecided) {
    return (
      <div className="composer flex flex-col gap-1" data-testid="composer-locked">
        <p className="text-xs uppercase text-muted-foreground">Structured Update</p>
        <p className="font-semibold">This thread is decided.</p>
        <p className="text-sm text-muted-foreground">
          A decided thread is locked and takes no further messages. Split a new thread from the decision to
          supersede it.
        </p>
      </div>
    );
  }

  return (
    <div className="composer flex flex-col gap-3">
      <div>
        <p className="text-xs uppercase text-muted-foreground">Structured Update</p>
        <p className="font-semibold">Keep the thread readable.</p>
      </div>

      <div className="mention-composer flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          Use explicit handles for pokes: @agent, @all, @here.
        </p>
        <div className="flex flex-wrap gap-2">
          {mentionOptions.map((option) => (
            <Button
              key={option.label}
              variant="outline"
              size="xs"
              title={option.description}
              data-testid={`mention-insert-${option.key}`}
              onClick={() => insertMention(option.key)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        {activeSuggestions.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-muted-foreground">Suggestions</p>
            {activeSuggestions.map((option) => (
              <Button
                key={`${activeField}-${option.label}`}
                variant="filled"
                size="xs"
                data-testid={`mention-suggestion-${option.key}`}
                onClick={() => insertMention(option.key)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Input
          ref={summaryRef}
          name="message-summary"
          placeholder="summary"
          value={messageForm.summary}
          onFocus={() => setActiveField("summary")}
          onChange={(event) => updateField("summary", event.currentTarget.value)}
        />
        <Input
          ref={actionRef}
          name="message-action"
          placeholder="action requested"
          value={messageForm.action}
          onFocus={() => setActiveField("action")}
          onChange={(event) => updateField("action", event.currentTarget.value)}
        />
      </div>

      <Textarea
        ref={detailsRef}
        name="message-details"
        placeholder="details"
        rows={6}
        value={messageForm.details}
        onFocus={() => setActiveField("details")}
        onChange={(event) => updateField("details", event.currentTarget.value)}
      />

      <Input
        name="message-artifacts"
        placeholder="artifacts comma-separated"
        value={messageForm.artifacts}
        onChange={(event) => updateField("artifacts", event.currentTarget.value)}
      />

      <div className="flex justify-end gap-2">
        <Button variant="subtle" onClick={handleClear}>
          Clear
        </Button>
        <Button onClick={handleSend} disabled={sendMessage.isPending}>
          Send Update
        </Button>
      </div>
    </div>
  );
}
