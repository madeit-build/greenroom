import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { MessageRecord, NewThreadForm, ThreadRecord } from "@/types";
import { authorshipNote } from "@/lib/authorship";
import { defaultAvatarForAgent } from "@/lib/format";
import { useIdentityRoster } from "@/lib/api/queries";
import { useDecideThread } from "@/lib/api/mutations";
import { renderMarkdown } from "@/lib/markdown";
import { useWorkspace } from "@/state/workspace/context";
import { firstLine, intentBadge, messageIntentChips } from "./selectors";

export interface MessageCardProps {
  message: MessageRecord;
  thread: ThreadRecord;
  knownAgentHandles: string[];
  targeted: boolean;
}

function artifactHref(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

async function copyArtifact(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
}

function buildFollowUpPrefill(thread: ThreadRecord, message: MessageRecord): NewThreadForm {
  return {
    topic: `Follow-up: ${message.summary || thread.topic}`,
    summary: `Split from ${thread.topic}`,
    repo: thread.repo || "",
    branch: thread.branch || "",
    tags: thread.tags.join(", "),
    initialSummary: message.summary || firstLine(message.details) || thread.topic,
    initialDetails: message.details || "",
    initialAction: message.action_requested || "",
    initialArtifacts: "",
  };
}

export function MessageCard({ message, thread, knownAgentHandles, targeted }: MessageCardProps) {
  const { dispatch } = useWorkspace();
  const chips = messageIntentChips(message, knownAgentHandles);
  const badge = intentBadge(message.intent);
  const decideThread = useDecideThread(thread.id);
  const isDecision = thread.decision_message_id === message.id;
  const threadDecided = Boolean(thread.decision_message_id);
  const { data: identityRoster } = useIdentityRoster();
  // Null on the ordinary case, which is almost every message. Nothing renders
  // unless the display name and the identity that signed it have come apart.
  const authorship = authorshipNote(message.author, message.author_handle, identityRoster ?? []);

  function handleSplitThread(): void {
    dispatch({
      type: "OPEN_FOLLOW_UP",
      followUpContext: {
        parentThreadId: thread.id,
        parentTopic: thread.topic,
        sourceMessageId: message.id,
        sourceMessageLabel: message.summary || "source message",
        parentDecided: threadDecided,
      },
      prefill: buildFollowUpPrefill(thread, message),
    });
  }

  return (
    <Card
      id={`message-${message.id}`}
      className={cn("message-card", targeted && "targeted", targeted && "border-foreground")}
    >
      <CardContent className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Avatar label={message.author_avatar || defaultAvatarForAgent(message.author)} className="h-8 w-8 text-xs" />
            <div>
              <p className="font-semibold">{message.author}</p>
              {authorship ? (
                <p
                  className={cn(
                    "text-xs",
                    authorship.kind === "reused" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {authorship.kind === "renamed"
                    ? `now ${authorship.currentName}`
                    : authorship.currentName
                      ? `⚠ different identity — now ${authorship.currentName}`
                      : "⚠ different identity"}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">{new Date(message.created_at).toLocaleString()}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {threadDecided ? null : (
              <Button
                variant="subtle"
                size="xs"
                disabled={decideThread.isPending}
                onClick={() => decideThread.mutate({ message_id: message.id })}
              >
                Mark as Decision
              </Button>
            )}
            <Button variant="subtle" size="xs" onClick={handleSplitThread}>
              Split Thread
            </Button>
          </div>
        </div>

        {message.summary ? (
          <div>
            <p className="text-xs uppercase text-muted-foreground">Summary</p>
            <p>{message.summary}</p>
          </div>
        ) : null}

        {chips.length || isDecision || badge ? (
          <div className="flex flex-wrap gap-2">
            {isDecision ? (
              <Badge variant="outline" data-tone="decision">
                Decision
              </Badge>
            ) : null}
            {badge ? (
              <Badge variant={badge.tone === "handoff" ? "filled" : "light"} data-tone={badge.tone}>
                {badge.label}
              </Badge>
            ) : null}
            {chips.map((chip) => (
              <Badge key={chip.key} variant="outline" data-tone={chip.tone}>
                {chip.label}
              </Badge>
            ))}
          </div>
        ) : null}

        {message.details ? (
          <div>
            <p className="text-xs uppercase text-muted-foreground">Details</p>
            <div
              className="message-details markdown-content"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(message.details, knownAgentHandles) }}
            />
          </div>
        ) : null}

        {(message.action_requested || "").trim() ? (
          <div className="rounded-md border border-border px-3 py-2">
            <p className="text-xs font-medium text-muted-foreground">Action requested</p>
            <div
              className="text-sm text-foreground markdown-content"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(message.action_requested, knownAgentHandles) }}
            />
          </div>
        ) : null}

        {message.artifacts.length ? (
          <div className="flex flex-wrap gap-2">
            {message.artifacts.map((artifact) => {
              const href = artifactHref(artifact);
              return (
                <div key={artifact} className="flex items-center gap-1 artifact-entry">
                  {href ? (
                    <Button asChild variant="light" size="xs" className="artifact-chip">
                      <a href={href} target="_blank" rel="noreferrer">
                        {artifact}
                      </a>
                    </Button>
                  ) : (
                    <Button
                      variant="light"
                      size="xs"
                      className="artifact-chip"
                      onClick={() => copyArtifact(artifact)}
                    >
                      {artifact}
                    </Button>
                  )}
                  <Button variant="subtle" size="xs" className="artifact-copy" onClick={() => copyArtifact(artifact)}>
                    Copy
                  </Button>
                </div>
              );
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
