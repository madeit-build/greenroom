// Port of frontend/src/components/GlobalRail.vue: the leftmost icon rail
// that switches ViewMode and opens the drawer's session tab.
import { ActionIcon, Stack, Tooltip } from "@mantine/core";
import {
  IconArchive,
  IconBolt,
  IconCircleCheck,
  IconClockHour4,
  IconLayoutKanban,
  IconLayoutSidebarLeftCollapse,
  IconSettings,
} from "@tabler/icons-react";
import type { Icon } from "@tabler/icons-react";
import type { ViewMode } from "@/types";
import { useWorkspace } from "@/state/workspace/context";

const VIEW_ITEMS: Array<{ key: ViewMode; label: string; icon: Icon }> = [
  { key: "needs-input", label: "Needs Input", icon: IconBolt },
  { key: "recent", label: "Recent", icon: IconClockHour4 },
  { key: "pending", label: "Pending", icon: IconLayoutKanban },
  { key: "resolved", label: "Resolved", icon: IconCircleCheck },
  { key: "archive", label: "Archive", icon: IconArchive },
];

export function GlobalRail() {
  const { state, dispatch } = useWorkspace();

  return (
    <Stack h="100%" justify="space-between" align="center" py="sm">
      <ActionIcon variant="subtle" color="ink" aria-label="Collapse navigation">
        <IconLayoutSidebarLeftCollapse size={20} stroke={1.8} />
      </ActionIcon>

      <Stack align="center" gap="xs">
        {VIEW_ITEMS.map((item) => {
          const active = state.currentView === item.key;
          return (
            <Tooltip key={item.key} label={item.label} position="right" withArrow>
              <ActionIcon
                variant={active ? "filled" : "subtle"}
                color="ink"
                aria-label={item.label}
                data-active={active}
                onClick={() => dispatch({ type: "SET_VIEW", view: item.key })}
              >
                <item.icon size={20} stroke={1.8} />
              </ActionIcon>
            </Tooltip>
          );
        })}
      </Stack>

      <Tooltip label="Settings" position="right" withArrow>
        <ActionIcon
          variant="subtle"
          color="ink"
          aria-label="Settings"
          onClick={() => dispatch({ type: "OPEN_DRAWER", tab: "session" })}
        >
          <IconSettings size={20} stroke={1.8} />
        </ActionIcon>
      </Tooltip>
    </Stack>
  );
}
