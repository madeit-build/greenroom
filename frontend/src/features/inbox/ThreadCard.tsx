// Port of one <button class="thread-row"> row from ThreadInboxPane.vue.
import type { ThreadRecord, WorkflowTone, MessageIntentTone } from "@/types";
import { defaultAvatarForAgent, relativeTime } from "@/lib/format";
import { mentionBadges, workflowSignal } from "./selectors";
import { cn } from "@/lib/cn";
import { Avatar } from "@/components/ui/avatar";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

// Brand is monochrome (ink scale only, no accent hue) — tones are
// distinguished by Badge variant/weight, not by color hue.
const WORKFLOW_VARIANT: Record<WorkflowTone, BadgeProps["variant"]> = {
  mine: "filled",
  theirs: "outline",
  muted: "light",
};

const MENTION_VARIANT: Record<MessageIntentTone, BadgeProps["variant"]> = {
  broadcast: "outline",
  targeted: "filled",
  action: "light",
};

export interface ThreadCardProps {
  thread: ThreadRecord;
  active: boolean;
  unreadCount: number;
  currentAgentName: string;
  currentIdentityHandle?: string | null;
  onSelect: () => void;
}

export function ThreadCard({
  thread,
  active,
  unreadCount,
  currentAgentName,
  currentIdentityHandle,
  onSelect,
}: ThreadCardProps) {
  const signal = workflowSignal(thread, currentAgentName, currentIdentityHandle);
  const badges = mentionBadges(thread, currentAgentName);

  return (
    <button type="button" onClick={onSelect} className="block w-full text-left" data-active={active}>
      <Card className={cn("p-3 transition-colors hover:bg-muted/60", active && "bg-muted")}>
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <Badge variant={WORKFLOW_VARIANT[signal.tone]}>{signal.label}</Badge>
            <span className="text-xs text-muted-foreground">
              {relativeTime(thread.latest_message_at || thread.updated_at)}
            </span>
          </div>

          <p className="font-semibold text-foreground">{thread.topic}</p>
          <p className="line-clamp-2 text-sm text-muted-foreground">{thread.summary}</p>

          {badges.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {badges.map((badge, index) => (
                <Badge key={`${badge.label}-${index}`} variant={MENTION_VARIANT[badge.tone]} className="text-[10px]">
                  {badge.label}
                </Badge>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1">
            <div className="flex items-center gap-1.5">
              <Avatar label={defaultAvatarForAgent(thread.created_by)} />
              <span className="text-xs text-foreground">{thread.created_by}</span>
            </div>
            {thread.repo && <span className="text-xs text-muted-foreground">{thread.repo}</span>}
            <span className="text-xs text-muted-foreground">{thread.message_count} messages</span>
            {unreadCount > 0 && <Badge variant="filled">{unreadCount} new</Badge>}
          </div>
        </div>
      </Card>
    </button>
  );
}
