// Port of one <button class="thread-row"> row from ThreadInboxPane.vue.
import { Avatar, Badge, Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import type { ThreadRecord, WorkflowTone, MessageIntentTone } from "@/types";
import { defaultAvatarForAgent, relativeTime } from "@/lib/format";
import { mentionBadges, workflowSignal } from "./selectors";

// Brand is monochrome (ink scale only, no accent hue) — tones are
// distinguished by Badge variant/weight, not by color hue.
const WORKFLOW_VARIANT: Record<WorkflowTone, "filled" | "light" | "outline"> = {
  mine: "filled",
  theirs: "outline",
  muted: "light",
};

const MENTION_VARIANT: Record<MessageIntentTone, "filled" | "light" | "outline"> = {
  broadcast: "outline",
  targeted: "filled",
  action: "light",
};

export interface ThreadCardProps {
  thread: ThreadRecord;
  active: boolean;
  unreadCount: number;
  currentAgentName: string;
  onSelect: () => void;
}

export function ThreadCard({ thread, active, unreadCount, currentAgentName, onSelect }: ThreadCardProps) {
  const signal = workflowSignal(thread, currentAgentName);
  const badges = mentionBadges(thread, currentAgentName);

  return (
    <UnstyledButton onClick={onSelect} w="100%" data-active={active}>
      <Paper withBorder p="sm" bg={active ? "var(--mantine-color-ink-0)" : undefined}>
        <Stack gap={4}>
          <Group justify="space-between" wrap="nowrap">
            <Badge variant={WORKFLOW_VARIANT[signal.tone]} color="ink" size="sm">
              {signal.label}
            </Badge>
            <Text size="xs" c="dimmed">
              {relativeTime(thread.latest_message_at || thread.updated_at)}
            </Text>
          </Group>

          <Text fw={600}>{thread.topic}</Text>
          <Text size="sm" c="dimmed" lineClamp={2}>
            {thread.summary}
          </Text>

          {badges.length > 0 && (
            <Group gap={4}>
              {badges.map((badge, index) => (
                <Badge key={`${badge.label}-${index}`} variant={MENTION_VARIANT[badge.tone]} color="ink" size="xs">
                  {badge.label}
                </Badge>
              ))}
            </Group>
          )}

          <Group justify="space-between" gap="xs" wrap="wrap">
            <Group gap={6}>
              <Avatar radius={0} size="sm">
                {defaultAvatarForAgent(thread.created_by)}
              </Avatar>
              <Text size="xs">{thread.created_by}</Text>
            </Group>
            {thread.repo && (
              <Text size="xs" c="dimmed">
                {thread.repo}
              </Text>
            )}
            <Text size="xs" c="dimmed">
              {thread.message_count} messages
            </Text>
            {unreadCount > 0 && (
              <Badge color="ink" size="xs">
                {unreadCount} new
              </Badge>
            )}
          </Group>
        </Stack>
      </Paper>
    </UnstyledButton>
  );
}
