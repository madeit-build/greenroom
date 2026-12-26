import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MessageCreatedResponse, MessageForm, MessageIntent } from "@/types";
import { activeMentionQuery, mentionableHandles, parseExplicitMentions } from "@/lib/mentions";
import { useSendMessage } from "@/lib/api/mutations";
import { useWorkspace } from "@/state/workspace/context";
import { cn } from "@/lib/cn";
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

  const actionRef = useRef<HTMLInputElement | null>(null);
  const detailsRef = useRef<HTMLTextAreaElement | null>(null);
  const [activeField, setActiveField] = useState<MessageField>("details");
  const pendingSelectionRef = useRef<{ field: MessageField; cursor: number } | null>(null);

  // From the last SUCCESSFUL send only. A send that never reached the server
  // has no opinion about routing, so a failure must not overwrite what the last
  // success reported -- replacing a fact with an absence is worse than silence.
  const [unresolvedMentions, setUnresolvedMentions] = useState<string[]>([]);
  // Reset during render on a thread change rather than in an effect, so a
  // warning earned in one thread is never briefly painted over another.
  const [warningThreadId, setWarningThreadId] = useState(threadId);
  if (warningThreadId !== threadId) {
    setWarningThreadId(threadId);
    setUnresolvedMentions([]);
  }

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

  // Intent is coupled to mentions because the backend only fans a message out
  // when resolve_attention_targets returns targets, which requires a mention
  // or a broadcast. Without one, intent is stored and nothing ever acts on it.
  const composedText = [messageForm.details, messageForm.action].join("\n");
  const mentions = parseExplicitMentions(composedText, knownAgentHandles);
  const hasBroadcast = mentions.broadcasts.length > 0;
  const mentionTargets = [...mentions.broadcasts, ...mentions.targeted.map((h) => `@${h}`)];
  const intentEnabled = mentionTargets.length > 0;
  // A handoff needs one owner; the server rejects the broadcast combination
  // with a 422, and offering it here would be offering a guaranteed error.
  const handoffAllowed = intentEnabled && !hasBroadcast;
  const effectiveIntent: MessageIntent = !intentEnabled
    ? "fyi"
    : messageForm.intent === "handoff" && !handoffAllowed
      ? "fyi"
      : messageForm.intent;

  function handleSend(): void {
    sendMessage.mutate(
      {
        summary: null,
        details: messageForm.details.trim() || null,
        action_requested: messageForm.action.trim() || null,
        artifacts: normalizedArtifacts(messageForm.artifacts),
        intent: effectiveIntent,
      },
      {
        onSuccess: (created: MessageCreatedResponse) => {
          dispatch({ type: "RESET_MESSAGE_FORM" });
          // Absent reads the same as empty: an older server that does not
          // report the field must not produce a warning.
          setUnresolvedMentions(created?.unresolved_mentions ?? []);
        },
      },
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

      <fieldset className="flex items-center gap-3" disabled={!intentEnabled}>
        <legend className="sr-only">Intent</legend>
        {(["fyi", "question", "answer", "handoff"] as const).map((value) => (
          <label
            key={value}
            className={cn(
              "flex items-center gap-1.5 text-xs",
              !intentEnabled && "opacity-50",
            )}
          >
            <input
              type="radio"
              name="message-intent"
              value={value}
              checked={effectiveIntent === value}
              disabled={value === "handoff" ? !handoffAllowed : !intentEnabled}
              onChange={() => updateField("intent", value)}
            />
            {value}
          </label>
        ))}
        <span className="text-xs text-muted-foreground">
          {intentEnabled
            ? `wakes ${mentionTargets.join(", ")}`
            : "applies when you @mention someone"}
        </span>
      </fieldset>

      <Input
        ref={actionRef}
        name="message-action"
        placeholder="action requested"
        value={messageForm.action}
        onFocus={() => setActiveField("action")}
        onChange={(event) => updateField("action", event.currentTarget.value)}
      />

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

      {/* Deliberately loud, because the failure it reports is silent: a mention
          of a name nobody holds routes to nobody and the author walks away
          believing they were heard. Never blocks the send -- the message is
          already posted by the time this renders, and a typo should not cost
          someone the text they wrote. */}
      {unresolvedMentions.length > 0 ? (
        <div
          role="status"
          data-testid="unresolved-mentions"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm"
        >
          <p className="font-semibold">
            {"⚠ "}
            {unresolvedMentions.map((name) => `@${name}`).join(", ")}
            {" reached nobody"}
          </p>
          <p className="text-xs text-muted-foreground">
            Nobody holds that name, so the message was posted but woke no one. Check the spelling
            and say it again, or use @all to reach everyone.
          </p>
        </div>
      ) : null}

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
