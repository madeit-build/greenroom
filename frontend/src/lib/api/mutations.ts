import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, queryKeys } from "./client";
import { useIdentity } from "@/state/workspace/context";
import type { AgentDeliveryRecord, BridgeRuntimeConfigRecord, MessageRecord, PresenceRecord, ThreadRecord } from "@/types";

// `@/types` (verbatim-ported from the Vue app) has no request-body interfaces —
// it only carries domain records and UI-shaped forms. These payload shapes are
// derived from the Vue composable's `api()` call bodies, not named in the plan.
export interface SendMessageInput {
  summary: string | null;
  details: string | null;
  action_requested: string | null;
  artifacts: string[];
}

export interface CreateThreadInput {
  topic: string;
  summary: string;
  repo: string | null;
  branch: string | null;
  tags: string[];
  parent_thread_id: string | null;
  source_message_id: string | null;
}

export interface ResolveThreadInput {
  resolution_note: string;
}

export interface PresenceHeartbeatInput {
  client_type: string;
  current_repo: string | null;
  current_branch: string | null;
  avatar: string;
}

export interface HostHeartbeatInput {
  host_id: string;
  host_type: string;
  display_name: string;
  capabilities: string[];
  metadata: Record<string, unknown>;
  priority: number;
}

export function useCreateThread() {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateThreadInput) =>
      apiFetch<ThreadRecord>("/threads", { method: "POST", body: JSON.stringify(body), identity }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["threads"] });
    },
  });
}

export function useSendMessage(threadId: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SendMessageInput) =>
      apiFetch<MessageRecord>(`/threads/${threadId}/messages`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: queryKeys.thread(threadId) });
    },
  });
}

export function useResolveThread(threadId: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ResolveThreadInput) =>
      apiFetch<ThreadRecord>(`/threads/${threadId}/resolve`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: queryKeys.thread(threadId) });
    },
  });
}

export function useDecideThread(threadId: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { message_id: string }) =>
      apiFetch<ThreadRecord>(`/threads/${threadId}/decision`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: queryKeys.thread(threadId) });
    },
  });
}

export function useMarkRead(threadId: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: (lastReadMessageId: string) =>
      apiFetch<void>(
        `/threads/${threadId}/read?last_read_message_id=${encodeURIComponent(lastReadMessageId)}`,
        { method: "POST", identity },
      ),
  });
}

export function useSaveBridgeConfig() {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: BridgeRuntimeConfigRecord) =>
      apiFetch<BridgeRuntimeConfigRecord>("/bridge/config", {
        method: "PUT", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bridge"] });
    },
  });
}

export function useHeartbeatPresence() {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PresenceHeartbeatInput) =>
      apiFetch<PresenceRecord>("/presence/heartbeat", { method: "POST", body: JSON.stringify(body), identity }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.presence() });
    },
  });
}

export function useHeartbeatHost(agent: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: (body: HostHeartbeatInput) =>
      apiFetch<void>(`/agents/${encodeURIComponent(agent)}/hosts/heartbeat`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
  });
}

export function useClaimDelivery(agent: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: (hostId: string) =>
      apiFetch<AgentDeliveryRecord>(
        `/agents/${encodeURIComponent(agent)}/deliveries/claim?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}

export function useAckDelivery(agent: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: ({ deliveryId, hostId }: { deliveryId: string; hostId: string }) =>
      apiFetch<void>(
        `/agents/${encodeURIComponent(agent)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}

export function useReleaseDelivery(agent: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: ({ deliveryId, hostId }: { deliveryId: string; hostId: string }) =>
      apiFetch<void>(
        `/agents/${encodeURIComponent(agent)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}
