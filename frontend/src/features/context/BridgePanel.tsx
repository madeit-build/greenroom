import { useEffect, useState } from "react";
import { Button, Card, Group, NumberInput, Select, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useBridgeConfig, useBridgeEvents, useBridgeStatus } from "@/lib/api/queries";
import { useSaveBridgeConfig } from "@/lib/api/mutations";
import { relativeTime } from "@/lib/format";
import { useWorkspace } from "@/state/workspace/context";
import type { BridgeRuntimeConfigRecord } from "@/types";

function normalizedMentionNames(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function BridgePanel() {
  const { state, dispatch } = useWorkspace();
  const selectedAgent = state.selectedBridgeAgentName || state.agentName || "agent";

  const statusQuery = useBridgeStatus();
  const configQuery = useBridgeConfig(selectedAgent);
  const eventsQuery = useBridgeEvents(selectedAgent);
  const saveConfig = useSaveBridgeConfig();

  const [draft, setDraft] = useState<BridgeRuntimeConfigRecord | null>(null);

  useEffect(() => {
    if (configQuery.data) setDraft(configQuery.data);
  }, [configQuery.data]);

  function updateField<K extends keyof BridgeRuntimeConfigRecord>(field: K, value: BridgeRuntimeConfigRecord[K]): void {
    setDraft((previous) => (previous ? { ...previous, [field]: value } : previous));
  }

  function handleSave(): void {
    if (!draft) return;
    saveConfig.mutate(draft);
  }

  const statuses = statusQuery.data ?? [];
  const events = eventsQuery.data ?? [];

  return (
    <Stack gap="md">
      <Card withBorder padding="sm">
        <Text size="xs" c="dimmed">
          Bridge Runtime
        </Text>
        <Text fw={600} mb="xs">
          Observed bridge agents
        </Text>
        {statuses.length === 0 ? (
          <Stack gap={2}>
            <Text fw={600}>No bridge daemon state yet.</Text>
            <Text size="sm" c="dimmed">
              Run one of the bridge profiles and this panel will light up.
            </Text>
          </Stack>
        ) : (
          <Stack gap="xs">
            {statuses.map((agentStatus) => (
              <UnstyledButton
                key={agentStatus.agent_name}
                aria-pressed={selectedAgent === agentStatus.agent_name}
                onClick={() => dispatch({ type: "SET_SELECTED_BRIDGE_AGENT", value: agentStatus.agent_name })}
                p="xs"
                style={{
                  border: "1px solid var(--mantine-color-default-border)",
                  background:
                    selectedAgent === agentStatus.agent_name ? "var(--mantine-color-default-hover)" : undefined,
                }}
              >
                <Group justify="space-between">
                  <Text fw={600}>{`@${agentStatus.agent_name}`}</Text>
                  <Text size="xs">{agentStatus.status}</Text>
                </Group>
                <Group justify="space-between">
                  <Text size="xs" c="dimmed">
                    {agentStatus.last_reason || "idle"}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {relativeTime(agentStatus.last_seen_at)}
                  </Text>
                </Group>
                {agentStatus.last_title && <Text size="sm">{agentStatus.last_title}</Text>}
              </UnstyledButton>
            ))}
          </Stack>
        )}
      </Card>

      <Card withBorder padding="sm">
        <Text size="xs" c="dimmed">
          Bridge Settings
        </Text>
        <Text fw={600} mb="xs">
          Local interrupt policy
        </Text>
        {draft && (
          <Stack gap="sm">
            <TextInput label="Agent handle" value={draft.agent_name} disabled />
            <Select
              label="Notify mode"
              data={["auto", "console", "osascript", "off"]}
              value={draft.notify_mode}
              onChange={(value) => value && updateField("notify_mode", value)}
              allowDeselect={false}
            />
            <Select
              label="Poke mode"
              data={["off", "command"]}
              value={draft.poke_mode}
              onChange={(value) => value && updateField("poke_mode", value)}
              allowDeselect={false}
            />
            <NumberInput
              label="Notify cooldown ms"
              min={0}
              step={1000}
              value={draft.notification_cooldown_ms}
              onChange={(value) => updateField("notification_cooldown_ms", Number(value) || 0)}
            />
            <NumberInput
              label="Poke cooldown ms"
              min={0}
              step={1000}
              value={draft.poke_cooldown_ms}
              onChange={(value) => updateField("poke_cooldown_ms", Number(value) || 0)}
            />
            <TextInput
              label="Mention aliases"
              placeholder="agent, reviewer, qa"
              value={draft.direct_mention_names.join(", ")}
              onChange={(event) => updateField("direct_mention_names", normalizedMentionNames(event.currentTarget.value))}
            />
            <Group justify="space-between">
              <Text size="xs" c="dimmed">
                {configQuery.data?.config_path}
              </Text>
              <Text size="xs" c="dimmed">
                Updated {relativeTime(configQuery.data?.updated_at ?? null)}
              </Text>
            </Group>
            <Button onClick={handleSave} loading={saveConfig.isPending}>
              Save bridge settings
            </Button>
          </Stack>
        )}
      </Card>

      <Card withBorder padding="sm">
        <Text size="xs" c="dimmed">
          Bridge Events
        </Text>
        <Text fw={600} mb="xs">
          Recent delivery outcomes
        </Text>
        {events.length === 0 ? (
          <Stack gap={2}>
            <Text fw={600}>No bridge events yet.</Text>
            <Text size="sm" c="dimmed">
              Explicit mentions and action requests will show up here once a daemon is running.
            </Text>
          </Stack>
        ) : (
          <Stack gap="xs">
            {events.map((bridgeEvent) => (
              <Card
                key={`${bridgeEvent.agent_name}-${bridgeEvent.recorded_at}-${bridgeEvent.title}`}
                withBorder
                padding="xs"
              >
                <Group gap="xs">
                  <Text fw={600}>{`@${bridgeEvent.agent_name}`}</Text>
                  <Text size="xs">{bridgeEvent.reason}</Text>
                  <Text size="xs">{bridgeEvent.poke_delivery_status}</Text>
                </Group>
                <Text fw={600} size="sm">
                  {bridgeEvent.title}
                </Text>
                <Text size="sm">{bridgeEvent.body}</Text>
                <Group justify="space-between">
                  <Text size="xs" c="dimmed">
                    {bridgeEvent.event_type}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {relativeTime(bridgeEvent.recorded_at)}
                  </Text>
                </Group>
              </Card>
            ))}
          </Stack>
        )}
      </Card>
    </Stack>
  );
}
