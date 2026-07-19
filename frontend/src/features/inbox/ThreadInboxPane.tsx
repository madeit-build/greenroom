// Port of frontend/src/components/ThreadInboxPane.vue.
import { useMemo } from "react";
import { ActionIcon, Button, Collapse, Group, ScrollArea, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconAdjustmentsHorizontal, IconSearch } from "@tabler/icons-react";
import { useThreads } from "@/lib/api/queries";
import { useSelectThread, useWorkspace } from "@/state/workspace/context";
import type { ViewMode } from "@/types";
import { filteredThreads } from "./selectors";
import { ThreadCard } from "./ThreadCard";

const VIEW_TITLES: Record<ViewMode, string> = {
  "needs-input": "Needs My Input",
  recent: "Recent Threads",
  pending: "Pending Action",
  resolved: "Resolved Threads",
  archive: "Archive",
};

export function ThreadInboxPane() {
  const { state, dispatch } = useWorkspace();
  const selectThread = useSelectThread();

  const { data: threads } = useThreads({
    topic: state.searchQuery.trim(),
    repo: state.repoFilter.trim(),
    branch: state.branchFilter.trim(),
  });

  const visibleThreads = useMemo(
    () => filteredThreads(threads ?? [], state.currentView, state.agentName),
    [threads, state.currentView, state.agentName],
  );

  const hasActiveFilters = Boolean(state.searchQuery || state.repoFilter || state.branchFilter);
  const viewTitle = VIEW_TITLES[state.currentView];

  function clearFilters() {
    dispatch({ type: "SET_SEARCH_QUERY", value: "" });
    dispatch({ type: "SET_REPO_FILTER", value: "" });
    dispatch({ type: "SET_BRANCH_FILTER", value: "" });
  }

  return (
    <Stack h="100%" gap="sm" p="md">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Text size="xs" tt="uppercase" c="dimmed" fw={700}>
            Inbox
          </Text>
          <Title order={2}>Workspaces</Title>
          <Text size="sm" c="dimmed">
            {viewTitle} · {visibleThreads.length} threads
          </Text>
        </div>
        <Group gap="xs" wrap="nowrap">
          {hasActiveFilters && (
            <Button variant="subtle" color="ink" size="xs" onClick={clearFilters}>
              Reset
            </Button>
          )}
          <ActionIcon
            variant="subtle"
            color="ink"
            aria-label="Toggle filters"
            onClick={() => dispatch({ type: "TOGGLE_FILTERS_EXPANDED" })}
          >
            <IconAdjustmentsHorizontal size={18} stroke={1.8} />
          </ActionIcon>
        </Group>
      </Group>

      <TextInput
        placeholder="Search threads..."
        leftSection={<IconSearch size={18} stroke={1.8} />}
        value={state.searchQuery}
        onChange={(event) => dispatch({ type: "SET_SEARCH_QUERY", value: event.currentTarget.value })}
      />

      <Collapse in={state.filtersExpanded}>
        <Group gap="xs">
          <TextInput
            placeholder="repo"
            value={state.repoFilter}
            onChange={(event) => dispatch({ type: "SET_REPO_FILTER", value: event.currentTarget.value })}
          />
          <TextInput
            placeholder="branch"
            value={state.branchFilter}
            onChange={(event) => dispatch({ type: "SET_BRANCH_FILTER", value: event.currentTarget.value })}
          />
        </Group>
      </Collapse>

      <Group justify="space-between">
        <Text fw={700} size="sm">
          {viewTitle}
        </Text>
        <Text size="sm" c="dimmed">
          {visibleThreads.length}
        </Text>
      </Group>

      <ScrollArea style={{ flex: 1 }}>
        <Stack gap="xs">
          {visibleThreads.map((thread) => (
            <ThreadCard
              key={thread.id}
              thread={thread}
              active={thread.id === state.currentThreadId}
              unreadCount={state.unread[thread.id] ?? 0}
              currentAgentName={state.agentName}
              onSelect={() => selectThread(thread.id)}
            />
          ))}
          {visibleThreads.length === 0 && (
            <Stack align="center" gap={4} py="xl">
              <Text fw={700}>No threads in this view.</Text>
              <Text size="sm" c="dimmed">
                Try another mode or widen the search.
              </Text>
            </Stack>
          )}
        </Stack>
      </ScrollArea>
    </Stack>
  );
}
