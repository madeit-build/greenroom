// Port of frontend/src/components/GlobalRail.vue: the leftmost icon rail
// that switches ViewMode and opens the drawer's session tab.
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
import { cn } from "@/lib/cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const VIEW_ITEMS: Array<{ key: ViewMode; label: string; icon: Icon }> = [
  { key: "needs-input", label: "Needs Input", icon: IconBolt },
  { key: "recent", label: "Recent", icon: IconClockHour4 },
  { key: "pending", label: "Pending", icon: IconLayoutKanban },
  { key: "resolved", label: "Resolved", icon: IconCircleCheck },
  { key: "archive", label: "Archive", icon: IconArchive },
];

function RailButton({
  icon: IconCmp,
  label,
  active,
  onClick,
}: {
  icon: Icon;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          data-active={active}
          onClick={onClick}
          className={cn(
            "flex h-9 w-9 items-center justify-center border border-transparent text-foreground transition-colors",
            "hover:border-border hover:bg-muted",
            active && "bg-primary text-primary-foreground hover:bg-primary/90",
          )}
        >
          <IconCmp size={20} stroke={1.8} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function GlobalRail() {
  const { state, dispatch } = useWorkspace();

  return (
    <div className="flex h-full flex-col items-center justify-between py-3">
      <RailButton
        icon={IconLayoutSidebarLeftCollapse}
        label="Collapse navigation"
        onClick={() => {
          /* layout-only, no dispatch in the Mantine version either */
        }}
      />

      <div className="flex flex-col items-center gap-2">
        {VIEW_ITEMS.map((item) => (
          <RailButton
            key={item.key}
            icon={item.icon}
            label={item.label}
            active={state.currentView === item.key}
            onClick={() => dispatch({ type: "SET_VIEW", view: item.key })}
          />
        ))}
      </div>

      <RailButton
        icon={IconSettings}
        label="Settings"
        onClick={() => dispatch({ type: "OPEN_DRAWER", tab: "session" })}
      />
    </div>
  );
}
