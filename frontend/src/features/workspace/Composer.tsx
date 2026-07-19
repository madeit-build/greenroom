import { useEffect, useRef, useState } from "react";
import { Button, Group, Stack, Text, Textarea, TextInput } from "@mantine/core";
import type { MessageForm } from "@/types";
import { activeMentionQuery, mentionableHandles } from "@/lib/mentions";
import { useSendMessage } from "@/lib/api/mutations";
import { useWorkspace } from "@/state/workspace/context";
import { normalizedArtifacts } from "./selectors";

export interface ComposerProps {
  threadId: string;
  knownAgentHandles: string[];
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

export function Composer({ threadId, knownAgentHandles }: ComposerProps) {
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

  return (
    <Stack gap="sm" className="composer">
      <div>
        <Text size="xs" tt="uppercase" c="dimmed">
          Structured Update
        </Text>
        <Text fw={600}>Keep the thread readable.</Text>
      </div>

      <Stack gap="xs" className="mention-composer">
        <Text size="xs" c="dimmed">
          Use explicit handles for pokes: @agent, @all, @here.
        </Text>
        <Group gap="xs">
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
        </Group>
        {activeSuggestions.length ? (
          <Group gap="xs">
            <Text size="xs" c="dimmed">
              Suggestions
            </Text>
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
          </Group>
        ) : null}
      </Stack>

      <Group grow>
        <TextInput
          ref={summaryRef}
          name="message-summary"
          placeholder="summary"
          value={messageForm.summary}
          onFocus={() => setActiveField("summary")}
          onChange={(event) => updateField("summary", event.currentTarget.value)}
        />
        <TextInput
          ref={actionRef}
          name="message-action"
          placeholder="action requested"
          value={messageForm.action}
          onFocus={() => setActiveField("action")}
          onChange={(event) => updateField("action", event.currentTarget.value)}
        />
      </Group>

      <Textarea
        ref={detailsRef}
        name="message-details"
        placeholder="details"
        rows={6}
        value={messageForm.details}
        onFocus={() => setActiveField("details")}
        onChange={(event) => updateField("details", event.currentTarget.value)}
      />

      <TextInput
        name="message-artifacts"
        placeholder="artifacts comma-separated"
        value={messageForm.artifacts}
        onChange={(event) => updateField("artifacts", event.currentTarget.value)}
      />

      <Group justify="flex-end">
        <Button variant="subtle" onClick={handleClear}>
          Clear
        </Button>
        <Button onClick={handleSend} loading={sendMessage.isPending}>
          Send Update
        </Button>
      </Group>
    </Stack>
  );
}
