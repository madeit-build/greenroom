import { useMemo } from "react";
import { Badge, Button, Group, Stack, Text, Title } from "@mantine/core";
import { relativeTime } from "@/lib/format";
import { useThread } from "@/lib/api/queries";
import { useResolveThread } from "@/lib/api/mutations";
import { useWorkspace } from "@/state/workspace/context";
import { MessageCard } from "./MessageCard";
import { Composer } from "./Composer";
import { decisionLensSummary, lensMessages, workflowSignal } from "./selectors";

function addHandle(handles: Set<string>, value: string | null | undefined): void {
  const normalized = (value || "").trim().toLowerCase();
  if (normalized) handles.add(normalized);
}

export function ThreadWorkspace() {
  const { state, dispatch } = useWorkspace();
  const { currentThreadId, targetMessageId, decisionLens, agentName, messageForm } = state;

  const threadQuery = useThread(currentThreadId);
  const thread = threadQuery.data?.thread ?? null;
  const messages = useMemo(() => threadQuery.data?.messages ?? [], [threadQuery.data]);

  const parentThreadId = thread?.parent_thread_id ?? null;
  const parentQuery = useThread(parentThreadId);
  const parentThread = parentQuery.data?.thread ?? null;
  const sourceMessage = useMemo(
    () => parentQuery.data?.messages.find((message) => message.id === thread?.source_message_id) ?? null,
    [parentQuery.data, thread?.source_message_id],
  );

  const resolveThread = useResolveThread(currentThreadId ?? "");

  const knownAgentHandles = useMemo(() => {
    const handles = new Set<string>();
    addHandle(handles, agentName);
    if (thread) {
      addHandle(handles, thread.created_by);
      addHandle(handles, thread.last_message_author);
    }
    messages.forEach((message) => addHandle(handles, message.author));
    parentQuery.data?.messages.forEach((message) => addHandle(handles, message.author));
    return Array.from(handles);
  }, [agentName, thread, messages, parentQuery.data]);

  const lens = lensMessages(messages, decisionLens);
  const summary = decisionLensSummary(decisionLens, lens.length);

  if (!thread) {
    return (
      <Stack align="center" justify="center" className="empty-state large" py="xl">
        <Text fw={700}>No thread selected.</Text>
        <Text c="dimmed">Pick a thread from the inbox or start a new one.</Text>
      </Stack>
    );
  }

  const signal = workflowSignal(thread, agentName);

  function handleResolve(): void {
    resolveThread.mutate({ resolution_note: messageForm.details.trim() || "Resolved from workspace." });
  }

  function handleOpenDrawerMap(): void {
    dispatch({ type: "OPEN_DRAWER", tab: "map" });
  }

  return (
    <Stack gap="lg" className="workspace-content">
      <Group justify="space-between" align="flex-start" component="header" className="thread-header">
        <Stack gap="xs" className="thread-header-copy">
          <Group gap="xs" className="thread-status-line">
            <Text size="xs" c="dimmed" className="pane-eyebrow">
              {thread.repo || "Engineering"}
            </Text>
            <Text size="xs" c="dimmed">
              •
            </Text>
            <Text size="xs" c="dimmed">
              {relativeTime(thread.latest_message_at || thread.updated_at)}
            </Text>
          </Group>
          <Title order={2}>{thread.topic}</Title>
          <Text>{thread.summary}</Text>

          {parentThread ? (
            <Group justify="space-between" className="thread-context-banner">
              <Stack gap={2} className="thread-context-copy">
                <Text size="xs" className="thread-context-label">
                  Follow-up thread
                </Text>
                <Text fw={700}>{parentThread.topic || "parent thread"}</Text>
                {sourceMessage ? (
                  <Text size="sm">
                    split from “{sourceMessage.summary || sourceMessage.action_requested || "source message"}”
                  </Text>
                ) : null}
              </Stack>
              <Text size="xs" className="thread-context-time">
                {relativeTime(sourceMessage?.created_at || thread.created_at)}
              </Text>
            </Group>
          ) : null}

          <Group gap="xs" className="thread-header-meta">
            <Badge variant="light" data-tone={signal.tone} className="thread-pill">
              {signal.label}
            </Badge>
            {thread.tags.map((tag) => (
              <Badge key={tag} variant="outline" className="thread-pill neutral">
                {tag}
              </Badge>
            ))}
            {thread.branch ? (
              <Badge variant="outline" className="thread-pill neutral">
                {thread.branch}
              </Badge>
            ) : null}
          </Group>
        </Stack>

        <Group className="thread-header-actions">
          <Button variant="default" onClick={handleOpenDrawerMap}>
            Thread Map
          </Button>
          <Button variant="default" onClick={handleResolve} loading={resolveThread.isPending}>
            Resolve
          </Button>
        </Group>
      </Group>

      <Stack gap="lg" className="thread-stream">
        {decisionLens !== "all" ? (
          <Group justify="space-between" className={`lens-summary-card lens-${decisionLens}`} p="md">
            <div>
              <Text size="xs" c="dimmed" className="pane-eyebrow">
                Decision Lens
              </Text>
              <Text fw={700}>{summary.label}</Text>
              <Text size="sm">{summary.description}</Text>
            </div>
            <Text className="lens-summary-count">{summary.countLabel}</Text>
          </Group>
        ) : null}

        <Stack gap="md" className="message-feed">
          {lens.map((message) => (
            <MessageCard
              key={message.id}
              message={message}
              thread={thread}
              knownAgentHandles={knownAgentHandles}
              targeted={targetMessageId === message.id}
            />
          ))}
        </Stack>

        <Composer threadId={thread.id} knownAgentHandles={knownAgentHandles} />
      </Stack>
    </Stack>
  );
}
