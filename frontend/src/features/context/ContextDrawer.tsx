import { useMemo } from "react";
import {
  ActionIcon,
  Anchor,
  Box,
  Button,
  Group,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from "@mantine/core";
import {
  IconAdjustmentsHorizontal,
  IconBellBolt,
  IconFileStack,
  IconLayoutSidebarRightCollapse,
  IconSparkles,
  IconTimeline,
} from "@tabler/icons-react";
import { useThread } from "@/lib/api/queries";
import { relativeTime } from "@/lib/format";
import { useWorkspace } from "@/state/workspace/context";
import type { DecisionLens, DrawerTab, TimelineMilestone } from "@/types";
import { decisionLensOptions, drawerArtifacts } from "./drawerSelectors";

const TAB_TITLES: Record<DrawerTab, string> = {
  map: "Thread Map",
  session: "Session",
  lenses: "Decision Lenses",
  artifacts: "Artifacts",
  bridge: "Bridge",
  insights: "Insights",
};

const LENS_DESCRIPTIONS: Record<DecisionLens, string> = {
  decisions: "Decision points first",
  "open-asks": "Unresolved asks first",
  artifacts: "Reference-heavy messages",
  handoffs: "Delegation and split moments",
  all: "Full chronological thread",
};

function artifactHref(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

function copyArtifact(value: string): void {
  void navigator.clipboard?.writeText(value);
}

export interface ContextDrawerProps {
  milestones?: TimelineMilestone[];
}

export function ContextDrawer({ milestones = [] }: ContextDrawerProps) {
  const { state, dispatch } = useWorkspace();
  const threadQuery = useThread(state.currentThreadId);
  const messages = threadQuery.data?.messages ?? [];
  const artifacts = useMemo(() => drawerArtifacts(messages), [messages]);
  const lensOptions = useMemo(() => decisionLensOptions(messages), [messages]);

  return (
    <Tabs
      value={state.drawerTab}
      onChange={(value) => value && dispatch({ type: "SET_DRAWER_TAB", tab: value as DrawerTab })}
      orientation="vertical"
      h="100%"
    >
      <Tabs.List>
        <Tabs.Tab value="map" leftSection={<IconTimeline size={18} stroke={1.8} />}>
          Thread Map
        </Tabs.Tab>
        <Tabs.Tab value="session" leftSection={<IconAdjustmentsHorizontal size={18} stroke={1.8} />}>
          Session
        </Tabs.Tab>
        <Tabs.Tab value="lenses" leftSection={<IconAdjustmentsHorizontal size={18} stroke={1.8} />}>
          Lenses
        </Tabs.Tab>
        <Tabs.Tab value="artifacts" leftSection={<IconFileStack size={18} stroke={1.8} />}>
          Artifacts
        </Tabs.Tab>
        <Tabs.Tab value="bridge" leftSection={<IconBellBolt size={18} stroke={1.8} />}>
          Bridge
        </Tabs.Tab>
        <Tabs.Tab value="insights" leftSection={<IconSparkles size={18} stroke={1.8} />}>
          Insights
        </Tabs.Tab>
      </Tabs.List>

      {state.drawerOpen && (
        <Box style={{ flex: 1, overflowY: "auto" }} p="sm">
          <Group justify="space-between" mb="sm">
            <Title order={4}>{TAB_TITLES[state.drawerTab]}</Title>
            <ActionIcon
              aria-label="Close context panel"
              variant="subtle"
              onClick={() => dispatch({ type: "CLOSE_DRAWER" })}
            >
              <IconLayoutSidebarRightCollapse size={18} stroke={1.8} />
            </ActionIcon>
          </Group>

          {state.drawerTab === "map" && (
            <Stack gap="xs">
              {milestones.length === 0 && (
                <Text size="sm" c="dimmed">
                  No milestones yet.
                </Text>
              )}
              {milestones.map((milestone) => (
                <UnstyledButton
                  key={`${milestone.kind}-${milestone.at}-${milestone.targetMessageId || "root"}`}
                  onClick={() => dispatch({ type: "SET_TARGET_MESSAGE", messageId: milestone.targetMessageId })}
                  p="xs"
                  style={{
                    border: "1px solid var(--mantine-color-default-border)",
                    background:
                      milestone.targetMessageId === state.targetMessageId
                        ? "var(--mantine-color-default-hover)"
                        : undefined,
                  }}
                >
                  <Text size="xs" tt="uppercase" c="dimmed">
                    {milestone.kind}
                  </Text>
                  <Text fw={600}>{milestone.title}</Text>
                  <Text size="sm">{milestone.copy}</Text>
                  <Text size="xs" c="dimmed">
                    {new Date(milestone.at).toLocaleString()}
                  </Text>
                </UnstyledButton>
              ))}
            </Stack>
          )}

          {state.drawerTab === "session" && (
            <Stack gap="sm">
              <Text size="xs" c="dimmed">
                Headers and presence identity
              </Text>
              <TextInput
                label="Agent name"
                placeholder="dex"
                value={state.agentName}
                onChange={(event) => dispatch({ type: "SET_AGENT_NAME", value: event.currentTarget.value })}
              />
              <TextInput
                label="Avatar"
                placeholder="DX"
                value={state.agentAvatar}
                onChange={(event) => dispatch({ type: "SET_AGENT_AVATAR", value: event.currentTarget.value })}
              />
              <TextInput
                label="Auth token"
                type="password"
                placeholder="optional"
                value={state.agentToken}
                onChange={(event) => dispatch({ type: "SET_AGENT_TOKEN", value: event.currentTarget.value })}
              />
              <Text size="xs" c="dimmed">
                Used for API write headers and browser presence heartbeats.
              </Text>
            </Stack>
          )}

          {state.drawerTab === "lenses" && (
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                Read the thread through the signal you care about.
              </Text>
              {lensOptions.map((lens) => (
                <UnstyledButton
                  key={lens.key}
                  p="xs"
                  onClick={() => dispatch({ type: "SET_DECISION_LENS", lens: lens.key })}
                  style={{
                    border: "1px solid var(--mantine-color-default-border)",
                    background:
                      state.decisionLens === lens.key ? "var(--mantine-color-default-hover)" : undefined,
                  }}
                >
                  <Group justify="space-between">
                    <Stack gap={0}>
                      <Text>{lens.label}</Text>
                      <Text size="xs" c="dimmed">
                        {LENS_DESCRIPTIONS[lens.key]}
                      </Text>
                    </Stack>
                    <Text>{lens.count}</Text>
                  </Group>
                </UnstyledButton>
              ))}
            </Stack>
          )}

          {state.drawerTab === "artifacts" && (
            <Stack gap="xs">
              {artifacts.length === 0 && (
                <Stack gap={2}>
                  <Text fw={600}>No artifacts yet.</Text>
                  <Text size="sm" c="dimmed">
                    Attach code, docs, or screenshots from the composer.
                  </Text>
                </Stack>
              )}
              {artifacts.map((artifact) => {
                const href = artifactHref(artifact.value);
                return (
                  <Group key={`${artifact.value}-${artifact.createdAt}`} justify="space-between" wrap="nowrap">
                    {href ? (
                      <Anchor href={href} target="_blank" rel="noreferrer">
                        {artifact.value}
                      </Anchor>
                    ) : (
                      <UnstyledButton onClick={() => copyArtifact(artifact.value)}>{artifact.value}</UnstyledButton>
                    )}
                    <Group gap="xs" wrap="nowrap">
                      <Text size="xs" c="dimmed">
                        {artifact.author} &middot; {relativeTime(artifact.createdAt)}
                      </Text>
                      <Button variant="subtle" size="compact-xs" onClick={() => copyArtifact(artifact.value)}>
                        Copy
                      </Button>
                    </Group>
                  </Group>
                );
              })}
            </Stack>
          )}

          {state.drawerTab === "bridge" && (
            <Text size="sm" c="dimmed">
              Bridge settings load here.
            </Text>
          )}

          {state.drawerTab === "insights" && (
            <Stack gap={2}>
              <Text fw={600}>Insights coming soon.</Text>
              <Text size="sm" c="dimmed">
                Leave room for future synthesis without crowding today&rsquo;s work surface.
              </Text>
            </Stack>
          )}
        </Box>
      )}
    </Tabs>
  );
}
