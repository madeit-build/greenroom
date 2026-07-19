import { Button, Card, Group, Stack, Text } from "@mantine/core";
import { useSelectThread, useWorkspace } from "@/state/workspace/context";
import type { AgentDeliveryRecord } from "@/types";

// Custom aria-live tray (not @mantine/notifications, per the migration plan)
// so browser deliveries stay driven by WorkspaceState's own
// browserNotifications list rather than a separate notifications store.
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
    <Stack
      gap="sm"
      aria-live="polite"
      aria-atomic="false"
      style={{ position: "fixed", top: 16, right: 16, zIndex: 400, width: 320 }}
    >
      {browserNotifications.map((delivery) => (
        <Card key={delivery.id} withBorder shadow="md" padding="sm">
          <Text fw={600}>{delivery.summary || "New agent-collab delivery"}</Text>
          <Text size="sm" c="dimmed">
            {delivery.details || delivery.action_requested || "Open the thread for context."}
          </Text>
          <Group justify="flex-end" mt="sm">
            <Button variant="default" size="compact-sm" onClick={() => dismiss(delivery.id)}>
              Dismiss
            </Button>
            <Button size="compact-sm" onClick={() => open(delivery)}>
              {delivery.message_id ? "Open message" : "Open thread"}
            </Button>
          </Group>
        </Card>
      ))}
    </Stack>
  );
}
