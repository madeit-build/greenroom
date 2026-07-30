import { useMemo, useState } from "react";
import {
  IconAdjustmentsHorizontal,
  IconBellBolt,
  IconFileStack,
  IconLayoutSidebarRightCollapse,
  IconSparkles,
  IconTimeline,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { useClaimIdentity } from "@/lib/api/mutations";
import { useThread } from "@/lib/api/queries";
import { relativeTime } from "@/lib/format";
import { useWorkspace } from "@/state/workspace/context";
import type { DecisionLens, DrawerTab, TimelineMilestone } from "@/types";
import { BridgePanel } from "./BridgePanel";
import { decisionLensOptions, drawerArtifacts } from "./drawerSelectors";
import { LineagePanel } from "./LineagePanel";

const TAB_TITLES: Record<DrawerTab, string> = {
  map: "Thread Map",
  session: "Session",
  lenses: "Decision Lenses",
  artifacts: "Artifacts",
  bridge: "Bridge",
  insights: "Insights",
};

const TAB_ITEMS: Array<{ key: DrawerTab; label: string; icon: typeof IconTimeline }> = [
  { key: "map", label: "Thread Map", icon: IconTimeline },
  { key: "session", label: "Session", icon: IconAdjustmentsHorizontal },
  { key: "lenses", label: "Lenses", icon: IconAdjustmentsHorizontal },
  { key: "artifacts", label: "Artifacts", icon: IconFileStack },
  { key: "bridge", label: "Bridge", icon: IconBellBolt },
  { key: "insights", label: "Insights", icon: IconSparkles },
];

const LENS_DESCRIPTIONS: Record<DecisionLens, string> = {
  "open-asks": "Unresolved asks first",
  artifacts: "Reference-heavy messages",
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

interface IdentityNotice {
  tone: "ok" | "error";
  text: string;
}

export function ContextDrawer({ milestones = [] }: ContextDrawerProps) {
  const { state, dispatch } = useWorkspace();
  const threadQuery = useThread(state.currentThreadId);
  const messages = threadQuery.data?.messages ?? [];
  const artifacts = useMemo(() => drawerArtifacts(messages), [messages]);
  const lensOptions = useMemo(() => decisionLensOptions(messages), [messages]);

  // A rename has to reach the server or it is not a rename: the name in this
  // form is only a label until an identity claims it. The outcome is shown
  // either way -- a refusal (409 name held, 400 unmentionable) that looked like
  // a success would be worse than the refusal itself.
  const claimIdentity = useClaimIdentity(state.identityHandle ?? "");
  const [identityNotice, setIdentityNotice] = useState<IdentityNotice | null>(null);

  function saveIdentity(): void {
    if (!state.identityHandle) {
      setIdentityNotice({
        tone: "error",
        text: "No identity yet — the server has not issued a handle for this browser.",
      });
      return;
    }
    setIdentityNotice(null);
    claimIdentity.mutate(
      { display_name: state.agentName.trim(), avatar: state.agentAvatar.trim() || null },
      {
        onSuccess: (identity) => {
          // Reflect what the server actually recorded, not what was typed: it
          // normalizes the name and bounds the avatar, and this local copy is
          // what mentionBadges compares @mentions against.
          dispatch({ type: "SET_AGENT_NAME", value: identity.display_name });
          if (identity.avatar) dispatch({ type: "SET_AGENT_AVATAR", value: identity.avatar });
          setIdentityNotice({ tone: "ok", text: `Saved. You post as @${identity.display_name}.` });
        },
        onError: (error) => {
          setIdentityNotice({
            tone: "error",
            text: error instanceof Error && error.message ? error.message : "Could not save that name.",
          });
        },
      },
    );
  }

  return (
    <Tabs
      value={state.drawerTab}
      onValueChange={(value) => dispatch({ type: "SET_DRAWER_TAB", tab: value as DrawerTab })}
      orientation="vertical"
      className="flex h-full"
    >
      <TabsList className="flex h-full w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-muted p-2">
        {TAB_ITEMS.map((item) => (
          <Tooltip key={item.key}>
            <TooltipTrigger asChild>
              <TabsTrigger
                value={item.key}
                aria-label={item.label}
                className="flex h-10 w-10 flex-col items-center justify-center p-0"
              >
                <item.icon size={18} stroke={1.8} />
              </TabsTrigger>
            </TooltipTrigger>
            <TooltipContent side="left">{item.label}</TooltipContent>
          </Tooltip>
        ))}
      </TabsList>

      {state.drawerOpen && (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-border p-3">
            <h2 className="text-base font-semibold text-foreground">{TAB_TITLES[state.drawerTab]}</h2>
            <Button
              aria-label="Close context panel"
              variant="subtle"
              size="icon"
              onClick={() => dispatch({ type: "CLOSE_DRAWER" })}
            >
              <IconLayoutSidebarRightCollapse size={18} stroke={1.8} />
            </Button>
          </div>

          <ScrollArea className="flex-1">
            <div className="p-3">
              <TabsContent value="map" className="flex flex-col gap-2">
                {milestones.length === 0 && <p className="text-sm text-muted-foreground">No milestones yet.</p>}
                {milestones.map((milestone) => (
                  <button
                    key={`${milestone.kind}-${milestone.at}-${milestone.targetMessageId || "root"}`}
                    type="button"
                    onClick={() => dispatch({ type: "SET_TARGET_MESSAGE", messageId: milestone.targetMessageId })}
                    className={cn(
                      "flex flex-col gap-1 border border-border p-2 text-left",
                      milestone.targetMessageId === state.targetMessageId && "bg-secondary",
                    )}
                  >
                    <span className="text-xs uppercase text-muted-foreground">{milestone.kind}</span>
                    <span className="font-semibold text-foreground">{milestone.title}</span>
                    <span className="text-sm">{milestone.copy}</span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(milestone.at).toLocaleString()}
                    </span>
                  </button>
                ))}
              </TabsContent>

              <TabsContent value="session" className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">Headers and presence identity</p>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-xs text-muted-foreground">Agent name</span>
                  <Input
                    placeholder="dex"
                    value={state.agentName}
                    onChange={(event) => dispatch({ type: "SET_AGENT_NAME", value: event.currentTarget.value })}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-xs text-muted-foreground">Avatar</span>
                  <Input
                    placeholder="DX"
                    value={state.agentAvatar}
                    onChange={(event) => dispatch({ type: "SET_AGENT_AVATAR", value: event.currentTarget.value })}
                  />
                </label>
                <div className="flex flex-col gap-1">
                  <Button size="sm" onClick={saveIdentity} disabled={claimIdentity.isPending}>
                    {claimIdentity.isPending ? "Saving name…" : "Save name and avatar"}
                  </Button>
                  {identityNotice && (
                    <p
                      role={identityNotice.tone === "error" ? "alert" : "status"}
                      className={cn(
                        "text-xs",
                        identityNotice.tone === "error" ? "text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {identityNotice.text}
                    </p>
                  )}
                </div>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-xs text-muted-foreground">Auth token</span>
                  <Input
                    type="password"
                    placeholder="optional"
                    value={state.agentToken}
                    onChange={(event) => dispatch({ type: "SET_AGENT_TOKEN", value: event.currentTarget.value })}
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  Used for API write headers and browser presence heartbeats.
                </p>
              </TabsContent>

              <TabsContent value="lenses" className="flex flex-col gap-4">
                {state.currentThreadId ? <LineagePanel threadId={state.currentThreadId} /> : null}
                <p className="text-sm font-semibold text-foreground">
                  Read the thread through the signal you care about.
                </p>
                {lensOptions.map((lens) => (
                  <button
                    key={lens.key}
                    type="button"
                    onClick={() => dispatch({ type: "SET_DECISION_LENS", lens: lens.key })}
                    className={cn(
                      "flex items-center justify-between gap-2 border border-border p-2 text-left",
                      state.decisionLens === lens.key && "bg-secondary",
                    )}
                  >
                    <span className="flex flex-col">
                      <span className="text-sm">{lens.label}</span>
                      <span className="text-xs text-muted-foreground">{LENS_DESCRIPTIONS[lens.key]}</span>
                    </span>
                    <span className="text-sm">{lens.count}</span>
                  </button>
                ))}
              </TabsContent>

              <TabsContent value="artifacts" className="flex flex-col gap-2">
                {artifacts.length === 0 && (
                  <div className="flex flex-col gap-0.5">
                    <p className="font-semibold text-foreground">No artifacts yet.</p>
                    <p className="text-sm text-muted-foreground">
                      Attach code, docs, or screenshots from the composer.
                    </p>
                  </div>
                )}
                {artifacts.map((artifact) => {
                  const href = artifactHref(artifact.value);
                  return (
                    <div
                      key={`${artifact.value}-${artifact.createdAt}`}
                      className="flex items-center justify-between gap-2"
                    >
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate text-sm underline underline-offset-2"
                        >
                          {artifact.value}
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => copyArtifact(artifact.value)}
                          className="truncate text-left text-sm"
                        >
                          {artifact.value}
                        </button>
                      )}
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="whitespace-nowrap text-xs text-muted-foreground">
                          {artifact.author} &middot; {relativeTime(artifact.createdAt)}
                        </span>
                        <Button variant="subtle" size="xs" onClick={() => copyArtifact(artifact.value)}>
                          Copy
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </TabsContent>

              <TabsContent value="bridge">
                <BridgePanel />
              </TabsContent>

              <TabsContent value="insights" className="flex flex-col gap-0.5">
                <p className="font-semibold text-foreground">Insights coming soon.</p>
                <p className="text-sm text-muted-foreground">
                  Leave room for future synthesis without crowding today&rsquo;s work surface.
                </p>
              </TabsContent>
            </div>
          </ScrollArea>
        </div>
      )}
    </Tabs>
  );
}
