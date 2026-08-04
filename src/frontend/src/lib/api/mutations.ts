import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, queryKeys } from "./client";
import { useIdentity } from "@/state/workspace/context";
import type {
  AgentDeliveryRecord,
  BridgeRuntimeConfigRecord,
  IdentityRecord,
  MessageIntent,
  MessageCreatedResponse,
  PresenceRecord,
  ThreadRecord,
} from "@/types";

// `@/types` (verbatim-ported from the Vue app) has no request-body interfaces —
// it only carries domain records and UI-shaped forms. These payload shapes are
// derived from the Vue composable's `api()` call bodies, not named in the plan.
export interface SendMessageInput {
  summary: string | null;
  details: string | null;
  action_requested: string | null;
  artifacts: string[];
  intent: MessageIntent;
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

export interface ClaimIdentityInput {
  display_name: string;
  avatar: string | null;
}

// The browser's half of "its existing name and avatar fields become a claim
// call". Without this the drawer's Agent name field only ever renamed a local
// copy: every message stayed signed with whatever name the identity was minted
// under, and mentionBadges (features/inbox/selectors.ts) compared @mentions
// against the local name, so the typed-in name rendered as "@you" while routing
// nowhere and the real name arrived looking like a stranger.
export function useClaimIdentity(identityHandle: string) {
  const identity = useIdentity();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ClaimIdentityInput) =>
      apiFetch<IdentityRecord>(`/identities/${encodeURIComponent(identityHandle)}/claim`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
    onSuccess: () => {
      // The roster is what resolves every presence row's and message's display
      // name, so a rename is only visible once it is refetched.
      qc.invalidateQueries({ queryKey: queryKeys.identityRoster() });
      qc.invalidateQueries({ queryKey: queryKeys.presence() });
    },
  });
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
      apiFetch<MessageCreatedResponse>(`/threads/${threadId}/messages`, {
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
      // decision_message_id is the operand for every child's supersedes flag,
      // so deciding rewrites this thread's own lineage answer.
      qc.invalidateQueries({ queryKey: ["thread-lineage", threadId] });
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
      // A locally-minted identity's own first heartbeat is exactly the
      // moment its roster row can appear; without this, this same tab could
      // wait for the next websocket presence broadcast (or never see one,
      // if this is the only browser open) to resolve its own display name.
      qc.invalidateQueries({ queryKey: queryKeys.identityRoster() });
    },
  });
}

export function useHeartbeatHost(identityHandle: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: (body: HostHeartbeatInput) =>
      apiFetch<void>(`/identities/${encodeURIComponent(identityHandle)}/hosts/heartbeat`, {
        method: "POST", body: JSON.stringify(body), identity,
      }),
  });
}

export function useClaimDelivery(identityHandle: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: (hostId: string) =>
      apiFetch<AgentDeliveryRecord>(
        `/identities/${encodeURIComponent(identityHandle)}/deliveries/claim?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}

export function useAckDelivery(identityHandle: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: ({ deliveryId, hostId }: { deliveryId: string; hostId: string }) =>
      apiFetch<void>(
        `/identities/${encodeURIComponent(identityHandle)}/deliveries/${encodeURIComponent(deliveryId)}/ack?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}

export function useReleaseDelivery(identityHandle: string) {
  const identity = useIdentity();
  return useMutation({
    mutationFn: ({ deliveryId, hostId }: { deliveryId: string; hostId: string }) =>
      apiFetch<void>(
        `/identities/${encodeURIComponent(identityHandle)}/deliveries/${encodeURIComponent(deliveryId)}/release?host_id=${encodeURIComponent(hostId)}`,
        { method: "POST", identity },
      ),
  });
}
