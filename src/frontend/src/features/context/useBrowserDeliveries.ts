import { useCallback, useRef } from "react";
import { useAckDelivery, useClaimDelivery, useReleaseDelivery } from "@/lib/api/mutations";
import { usePersistentState } from "@/state/usePersistentState";
import { useWorkspace } from "@/state/workspace/context";
import type { AgentDeliveryRecord } from "@/types";

const NO_PENDING_DELIVERY = "No pending delivery found";

export interface DeliveryLoopContext {
  claim: () => Promise<AgentDeliveryRecord | null>;
  notify: (delivery: AgentDeliveryRecord) => void;
  ack: (deliveryId: string) => Promise<void>;
  release: (deliveryId: string) => Promise<void>;
}

// Ported from the Vue composable's `consumeBrowserDeliveries`: claims one
// delivery at a time, notifies, then acks; a failure mid-item releases the
// claim (so another host can pick it up) and rethrows to the caller, who
// stops the loop. An empty claim ("No pending delivery found", surfaced by
// `claim` returning null) is a clean stop, not an error.
export async function consumeBrowserDeliveries(ctx: DeliveryLoopContext): Promise<void> {
  for (;;) {
    const delivery = await ctx.claim();
    if (!delivery) break;
    try {
      ctx.notify(delivery);
      await ctx.ack(delivery.id);
    } catch (error) {
      await ctx.release(delivery.id).catch(() => {});
      throw error;
    }
  }
}

export function targetsCurrentThread(delivery: AgentDeliveryRecord, currentThreadId: string | null): boolean {
  return Boolean(delivery.thread_id && delivery.thread_id === currentThreadId);
}

// Matches the Vue composable's `notifyBrowserDelivery`: a delivery for the
// thread already open gets no system notification (it's already visible in
// the tray/workspace); anything else fires a tagged `Notification` so a
// duplicate delivery replaces its own toast instead of stacking.
export function maybeFireBrowserNotification(
  delivery: AgentDeliveryRecord,
  currentThreadId: string | null,
  onOpen: () => void,
): void {
  if (targetsCurrentThread(delivery, currentThreadId)) return;
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;

  const headline = delivery.summary || "New Greenroom delivery";
  const from = delivery.sender_display_name ? ` from ${delivery.sender_display_name}` : "";
  const prefix =
    delivery.intent === "question" ? `Question${from}: ` :
    delivery.intent === "answer" ? `Answer${from}: ` :
    delivery.intent === "handoff" ? `Handoff${from}: ` : "";
  const notification = new Notification(`${prefix}${headline}`, {
    body: delivery.details || delivery.action_requested || "Open the thread for context.",
    tag: delivery.id,
  });
  notification.onclick = () => {
    window.focus();
    onOpen();
    notification.close();
  };
}

export function useBrowserDeliveries(): { consume: () => Promise<void> } {
  const { state, dispatch } = useWorkspace();
  const [browserHostId] = usePersistentState<string>("browserHostId", () => `browser-${crypto.randomUUID()}`);
  // Deliveries route on the resolved identity handle now, not the display
  // name; the empty-string fallback keeps these hooks callable before
  // resolution finishes (rules of hooks), same as before agentName landed.
  const identityHandle = state.identityHandle ?? "";

  const claimDelivery = useClaimDelivery(identityHandle);
  const ackDelivery = useAckDelivery(identityHandle);
  const releaseDelivery = useReleaseDelivery(identityHandle);

  const inFlightRef = useRef(false);
  const currentThreadIdRef = useRef(state.currentThreadId);
  currentThreadIdRef.current = state.currentThreadId;

  const consume = useCallback(async () => {
    if (inFlightRef.current || !identityHandle) return;
    inFlightRef.current = true;
    try {
      await consumeBrowserDeliveries({
        claim: async () => {
          try {
            return await claimDelivery.mutateAsync(browserHostId);
          } catch (error) {
            if (error instanceof Error && error.message.includes(NO_PENDING_DELIVERY)) {
              return null;
            }
            throw error;
          }
        },
        notify: (delivery) => {
          dispatch({ type: "PUSH_BROWSER_NOTIFICATION", delivery });
          maybeFireBrowserNotification(delivery, currentThreadIdRef.current, () => {
            dispatch({ type: "DISMISS_BROWSER_NOTIFICATION", deliveryId: delivery.id });
          });
        },
        ack: (deliveryId) => ackDelivery.mutateAsync({ deliveryId, hostId: browserHostId }),
        release: (deliveryId) => releaseDelivery.mutateAsync({ deliveryId, hostId: browserHostId }),
      });
    } catch (error) {
      console.error("browser delivery consume failed", error);
    } finally {
      inFlightRef.current = false;
    }
  }, [identityHandle, browserHostId, claimDelivery, ackDelivery, releaseDelivery, dispatch]);

  return { consume };
}
