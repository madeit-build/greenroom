import { Anchor, Badge, Button, Group, Paper, Stack, Text } from "@mantine/core";
import type { MessageRecord, NewThreadForm, ThreadRecord } from "@/types";
import { defaultAvatarForAgent } from "@/lib/format";
import { renderMarkdown } from "@/lib/markdown";
import { useWorkspace } from "@/state/workspace/context";
import { messageIntentChips } from "./selectors";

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
    initialSummary: message.summary || "Follow-up",
    initialDetails: message.details || "",
    initialAction: message.action_requested || "",
    initialArtifacts: "",
  };
}

export function MessageCard({ message, thread, knownAgentHandles, targeted }: MessageCardProps) {
  const { dispatch } = useWorkspace();
  const chips = messageIntentChips(message, knownAgentHandles);

  function handleSplitThread(): void {
    dispatch({
      type: "OPEN_FOLLOW_UP",
      followUpContext: {
        parentThreadId: thread.id,
        parentTopic: thread.topic,
        sourceMessageId: message.id,
        sourceMessageLabel: message.summary || "source message",
      },
      prefill: buildFollowUpPrefill(thread, message),
    });
  }

  return (
    <Paper
      id={`message-${message.id}`}
      className={`message-card${targeted ? " targeted" : ""}`}
      withBorder
      p="md"
    >
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start">
          <Group gap="sm" align="flex-start">
            <Badge circle size="lg" variant="light">
              {message.author_avatar || defaultAvatarForAgent(message.author)}
            </Badge>
            <div>
              <Text fw={600}>{message.author}</Text>
              <Text size="xs" c="dimmed">
                {new Date(message.created_at).toLocaleString()}
              </Text>
            </div>
          </Group>
          <Button variant="subtle" size="xs" onClick={handleSplitThread}>
            Split Thread
          </Button>
        </Group>

        {message.summary ? (
          <div>
            <Text size="xs" tt="uppercase" c="dimmed">
              Summary
            </Text>
            <Text>{message.summary}</Text>
          </div>
        ) : null}

        {chips.length ? (
          <Group gap="xs">
            {chips.map((chip) => (
              <Badge key={chip.key} variant="outline" data-tone={chip.tone}>
                {chip.label}
              </Badge>
            ))}
          </Group>
        ) : null}

        {message.details ? (
          <div>
            <Text size="xs" tt="uppercase" c="dimmed">
              Details
            </Text>
            <div
              className="message-details markdown-content"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(message.details, knownAgentHandles) }}
            />
          </div>
        ) : null}

        {message.action_requested ? (
          <div>
            <Text size="xs" tt="uppercase" c="dimmed">
              Action Requested
            </Text>
            <div
              className="markdown-content"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(message.action_requested, knownAgentHandles) }}
            />
          </div>
        ) : null}

        {message.artifacts.length ? (
          <Group gap="xs">
            {message.artifacts.map((artifact) => {
              const href = artifactHref(artifact);
              return (
                <Group key={artifact} gap={4} className="artifact-entry">
                  {href ? (
                    <Anchor href={href} target="_blank" rel="noreferrer" className="artifact-chip">
                      {artifact}
                    </Anchor>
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
                </Group>
              );
            })}
          </Group>
        ) : null}
      </Stack>
    </Paper>
  );
}
