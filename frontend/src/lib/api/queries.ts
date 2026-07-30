import { useQuery } from "@tanstack/react-query";
import { apiFetch, queryKeys } from "./client";
import { useIdentity } from "@/state/workspace/context";
import type {
  BridgeEventRecord,
  BridgeRuntimeConfigRecord,
  BridgeStatusRecord,
  IdentityRecord,
  PresenceRecord,
  SessionConfig,
  ThreadDetail,
  ThreadLineage,
  ThreadRecord,
} from "@/types";

export function useSessionConfig() {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.sessionConfig(),
    queryFn: () => apiFetch<SessionConfig>("/session/config", { identity }),
  });
}

export function useThreads(filters: { topic?: string; repo?: string; branch?: string }) {
  const identity = useIdentity();
  const params = new URLSearchParams({ limit: "200" });
  if (filters.topic) params.set("topic", filters.topic);
  if (filters.repo) params.set("repo", filters.repo);
  if (filters.branch) params.set("branch", filters.branch);
  return useQuery({
    queryKey: queryKeys.threads(filters),
    queryFn: () => apiFetch<ThreadRecord[]>(`/threads?${params}`, { identity }),
  });
}

export function useThread(id: string | null) {
  const identity = useIdentity();
  return useQuery({
    queryKey: id ? queryKeys.thread(id) : ["thread", "none"],
    queryFn: () => apiFetch<ThreadDetail>(`/threads/${id}`, { identity }),
    enabled: id != null,
  });
}

export function useThreadLineage(threadId: string | null) {
  const identity = useIdentity();
  return useQuery({
    queryKey: ["thread-lineage", threadId],
    enabled: Boolean(threadId),
    queryFn: () => apiFetch<ThreadLineage>(`/threads/${threadId}/lineage`, { identity }),
  });
}

export function usePresence() {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.presence(),
    queryFn: () => apiFetch<PresenceRecord[]>("/presence", { identity }),
  });
}

// The identity roster (handle -> display_name/avatar). PresenceRecord and
// AgentDeliveryRecord only carry the opaque handle now, so anywhere the UI
// needs to show a human a name for one of those, it resolves it through this
// roster rather than rendering the handle itself.
export function useIdentityRoster() {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.identityRoster(),
    queryFn: () => apiFetch<IdentityRecord[]>("/identities", { identity }),
    // Presence changes invalidate this roster roughly once per 15s heartbeat
    // cycle (useLiveUpdates.ts, useHeartbeatPresence's onSuccess) — that
    // invalidation forces a refetch regardless of staleTime, so this doesn't
    // gate that. What it does gate: a second component mounting this same
    // query moments after the first shouldn't trigger its own redundant
    // fetch-on-mount while the roster is still fresh.
    staleTime: 10_000,
  });
}

export function useBridgeStatus() {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.bridgeStatus(),
    queryFn: () => apiFetch<BridgeStatusRecord[]>("/bridge/status", { identity }),
  });
}

export function useBridgeConfig(agent: string) {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.bridgeConfig(agent),
    queryFn: () =>
      apiFetch<BridgeRuntimeConfigRecord>(`/bridge/config?agent_name=${encodeURIComponent(agent)}`, { identity }),
    enabled: Boolean(agent),
  });
}

export function useBridgeEvents(agent: string) {
  const identity = useIdentity();
  return useQuery({
    queryKey: queryKeys.bridgeEvents(agent),
    queryFn: () => {
      const query = agent ? `?agent_name=${encodeURIComponent(agent)}&limit=30` : "?limit=30";
      return apiFetch<BridgeEventRecord[]>(`/bridge/events${query}`, { identity });
    },
  });
}
