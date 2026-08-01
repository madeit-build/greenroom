import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { useBridgeConfig, useBridgeEvents, useBridgeStatus } from "@/lib/api/queries";
import { useSaveBridgeConfig } from "@/lib/api/mutations";
import { relativeTime } from "@/lib/format";
import { useWorkspace } from "@/state/workspace/context";
import type { BridgeRuntimeConfigRecord } from "@/types";

const NOTIFY_MODES = ["auto", "console", "osascript", "off"] as const;
const POKE_MODES = ["off", "command"] as const;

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
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Bridge Runtime</p>
          <p className="font-semibold text-foreground">Observed bridge agents</p>
          {statuses.length === 0 ? (
            <div className="flex flex-col gap-0.5">
              <p className="font-semibold text-foreground">No bridge daemon state yet.</p>
              <p className="text-sm text-muted-foreground">
                Run one of the bridge profiles and this panel will light up.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {statuses.map((agentStatus) => (
                <button
                  key={agentStatus.agent_name}
                  type="button"
                  aria-pressed={selectedAgent === agentStatus.agent_name}
                  onClick={() => dispatch({ type: "SET_SELECTED_BRIDGE_AGENT", value: agentStatus.agent_name })}
                  className={cn(
                    "flex flex-col gap-1 border border-border p-2 text-left",
                    selectedAgent === agentStatus.agent_name && "bg-secondary",
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-foreground">{`@${agentStatus.agent_name}`}</span>
                    <span className="text-xs">{agentStatus.status}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">{agentStatus.last_reason || "idle"}</span>
                    <span className="text-xs text-muted-foreground">{relativeTime(agentStatus.last_seen_at)}</span>
                  </div>
                  {agentStatus.last_title && <span className="text-sm">{agentStatus.last_title}</span>}
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Bridge Settings</p>
          <p className="font-semibold text-foreground">Local interrupt policy</p>
          {draft && (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Agent handle</span>
                <Input value={draft.agent_name} disabled />
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Notify mode</span>
                <Select value={draft.notify_mode} onValueChange={(value) => updateField("notify_mode", value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {NOTIFY_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {mode}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Poke mode</span>
                <Select value={draft.poke_mode} onValueChange={(value) => updateField("poke_mode", value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {POKE_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {mode}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Notify cooldown ms</span>
                <NumberInput
                  min={0}
                  step={1000}
                  value={draft.notification_cooldown_ms}
                  onChange={(value) => updateField("notification_cooldown_ms", value)}
                />
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Poke cooldown ms</span>
                <NumberInput
                  min={0}
                  step={1000}
                  value={draft.poke_cooldown_ms}
                  onChange={(value) => updateField("poke_cooldown_ms", value)}
                />
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs text-muted-foreground">Mention aliases</span>
                <Input
                  placeholder="agent, reviewer, qa"
                  value={draft.direct_mention_names.join(", ")}
                  onChange={(event) =>
                    updateField("direct_mention_names", normalizedMentionNames(event.currentTarget.value))
                  }
                />
              </label>

              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{configQuery.data?.config_path}</span>
                <span className="text-xs text-muted-foreground">
                  Updated {relativeTime(configQuery.data?.updated_at ?? null)}
                </span>
              </div>

              <Button onClick={handleSave} disabled={saveConfig.isPending}>
                {saveConfig.isPending ? "Saving…" : "Save bridge settings"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Bridge Events</p>
          <p className="font-semibold text-foreground">Recent delivery outcomes</p>
          {events.length === 0 ? (
            <div className="flex flex-col gap-0.5">
              <p className="font-semibold text-foreground">No bridge events yet.</p>
              <p className="text-sm text-muted-foreground">
                Explicit mentions and action requests will show up here once a daemon is running.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {events.map((bridgeEvent) => (
                <Card key={`${bridgeEvent.agent_name}-${bridgeEvent.recorded_at}-${bridgeEvent.title}`}>
                  <CardContent className="flex flex-col gap-1 p-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">{`@${bridgeEvent.agent_name}`}</span>
                      <span className="text-xs">{bridgeEvent.reason}</span>
                      <span className="text-xs">{bridgeEvent.poke_delivery_status}</span>
                    </div>
                    <p className="text-sm font-semibold text-foreground">{bridgeEvent.title}</p>
                    <p className="text-sm">{bridgeEvent.body}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">{bridgeEvent.event_type}</span>
                      <span className="text-xs text-muted-foreground">{relativeTime(bridgeEvent.recorded_at)}</span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
