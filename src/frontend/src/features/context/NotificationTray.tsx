import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { intentBadge } from "@/features/workspace/selectors";
import { useSelectThread, useWorkspace } from "@/state/workspace/context";
import type { AgentDeliveryRecord } from "@/types";

// Custom aria-live tray (not a library toast) so browser deliveries stay
// driven by WorkspaceState's own browserNotifications list rather than a
// separate notifications store.
export function NotificationTray() {
  const { state, dispatch } = useWorkspace();
  const selectThread = useSelectThread();
  const { browserNotifications } = state;

  if (browserNotifications.length === 0) return null;

  function dismiss(deliveryId: string): void {
    dispatch({ type: "DISMISS_BROWSER_NOTIFICATION", deliveryId });
  }

  function open(delivery: AgentDeliveryRecord): void {
    dismiss(delivery.id);
    if (delivery.thread_id) {
      selectThread(delivery.thread_id, delivery.message_id);
    }
  }

  return (
    <div aria-live="polite" aria-atomic="false" className="fixed right-4 top-4 z-[400] flex max-h-[calc(100dvh-2rem)] w-80 flex-col gap-3 overflow-y-auto">
      {browserNotifications.map((delivery) => {
        const deliveryBadge = intentBadge(delivery.intent);
        return (
          <Card key={delivery.id}>
            <CardContent className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <p className="line-clamp-3 min-w-0 break-words font-semibold text-foreground">
                  {delivery.summary || "New Greenroom delivery"}
                </p>
                {deliveryBadge ? (
                  <Badge variant={deliveryBadge.tone === "handoff" ? "filled" : "light"} data-tone={deliveryBadge.tone}>
                    {deliveryBadge.label}
                  </Badge>
                ) : null}
              </div>
              {delivery.sender_display_name ? (
                <p className="text-xs text-muted-foreground">from {delivery.sender_display_name}</p>
              ) : null}
              <p className="line-clamp-4 break-words text-sm text-muted-foreground">
                {delivery.details || delivery.action_requested || "Open the thread for context."}
              </p>
              <div className="mt-1 flex justify-end gap-2">
                <Button variant="outline" size="xs" onClick={() => dismiss(delivery.id)}>
                  Dismiss
                </Button>
                <Button size="xs" onClick={() => open(delivery)}>
                  {delivery.message_id ? "Open message" : "Open thread"}
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
