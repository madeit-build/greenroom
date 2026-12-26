// shadcn shell: wires the three re-skinned seams (inbox, workspace, context)
// into the CSS-grid shell, replacing Mantine's <AppShell>. Parity reference:
// the old Vue root `App.vue` + its `useAgentCollabWorkspace` composable.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { IconPlus } from "@tabler/icons-react";

import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ContextDrawer } from "@/features/context/ContextDrawer";
import { NewThreadModal } from "@/features/context/NewThreadModal";
import { NotificationTray } from "@/features/context/NotificationTray";
import { useBrowserDeliveries } from "@/features/context/useBrowserDeliveries";
import { GlobalRail } from "@/features/inbox/GlobalRail";
import { filteredThreads } from "@/features/inbox/selectors";
import { ThreadInboxPane } from "@/features/inbox/ThreadInboxPane";
import { buildTimelineMilestones } from "@/features/workspace/timeline";
import { ThreadWorkspace } from "@/features/workspace/ThreadWorkspace";
import { WelcomeScreen } from "@/features/welcome/WelcomeScreen";
import { useHeartbeatHost, useHeartbeatPresence, useMarkRead } from "@/lib/api/mutations";
import { useIdentityRoster, usePresence, useSessionConfig, useThread, useThreads } from "@/lib/api/queries";
import { cn } from "@/lib/cn";
import { defaultAvatarForAgent } from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import { useSelectThread, useWorkspace } from "@/state/workspace/context";
import { useUrlThreadState } from "@/state/useUrlThreadState";
import type { Identity } from "@/identity";
import type { ThemePreference } from "@/types";

const PRESENCE_HEARTBEAT_INTERVAL_MS = 15_000;
const BRIDGE_SURFACE_POLL_INTERVAL_MS = 10_000;

const THEME_LABEL: Record<ThemePreference, string> = {
  system: "System",
  dark: "Dark",
  light: "Light",
};

// Shown in place of a presence entry's name/avatar while its identity roster
// row hasn't arrived yet (there is a real window before that fetch lands,
// even though presence changes now invalidate the roster — see
// lib/useLiveUpdates.ts and useHeartbeatPresence). Deliberately not derived
// from member.agent_handle in any way: no substring of an opaque handle is
// ever acceptable here, and this must read as "not resolved yet," not as a
// real (if terse) name.
const PENDING_IDENTITY_AVATAR = "?";
const PENDING_IDENTITY_LABEL = "resolving name…";

function browserHostStorageKey(): string {
  return "agent-collab:browserHostId";
}

// Mirrors the Vue composable's module-level `currentBrowserHostId()`: one
// stable id shared by delivery claim/ack/release (owned by
// useBrowserDeliveries's own usePersistentState) and the host-heartbeat
// registration below. Written eagerly here (unlike usePersistentState, which
// only persists on an explicit `update()`) so whichever of the two call
// sites runs first in this render wins, and the other reads the same value
// back out of localStorage instead of minting its own id.
function ensureBrowserHostId(): string {
  const existing = window.localStorage.getItem(browserHostStorageKey());
  if (existing) return existing;
  const generated = `browser-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
  window.localStorage.setItem(browserHostStorageKey(), generated);
  return generated;
}

function resolveTheme(preference: ThemePreference): "light" | "dark" {
  if (preference !== "system") return preference;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const { state, dispatch } = useWorkspace();
  const selectThread = useSelectThread();
  const urlThreadState = useUrlThreadState();
  const queryClient = useQueryClient();

  const [browserHostId] = useState(ensureBrowserHostId);
  const { consume: consumeBrowserDeliveries } = useBrowserDeliveries();

  const { connectionStatus } = useLiveUpdates({
    currentThreadId: state.currentThreadId,
    agentName: state.agentName,
    identity: { handle: state.identityHandle, credential: state.identityCredential },
    onDeliveryChanged: () => {
      consumeBrowserDeliveries().catch(() => {});
    },
  });

  const { data: presenceList } = usePresence();
  const { data: identityRoster } = useIdentityRoster();
  const { data: threads } = useThreads({
    topic: state.searchQuery.trim(),
    repo: state.repoFilter.trim(),
    branch: state.branchFilter.trim(),
  });
  const { data: currentThreadDetail } = useThread(state.currentThreadId);
  const currentThread = currentThreadDetail?.thread ?? null;
  const sessionConfigQuery = useSessionConfig();

  const heartbeatPresence = useHeartbeatPresence();
  const heartbeatHost = useHeartbeatHost(state.identityHandle ?? "");
  const markRead = useMarkRead(state.currentThreadId ?? "");

  const topPresence = useMemo(() => (presenceList ?? []).slice(0, 4), [presenceList]);

  // PresenceRecord only carries the opaque agent_handle now (no display name
  // of its own), so anywhere a presence entry needs a human-readable label,
  // resolve it through the identity roster (GET /identities) rather than
  // rendering the handle.
  const displayNameByHandle = useMemo(() => {
    const map = new Map<string, string>();
    (identityRoster ?? []).forEach((row) => map.set(row.handle, row.display_name));
    return map;
  }, [identityRoster]);

  // Cross-seam fix: broaden the mention typeahead's known-handle set beyond
  // the current thread's own participants (every known identity's display
  // name + every loaded thread's authors), matching the Vue composable's
  // `knownAgentHandles` (~useAgentCollabWorkspace.ts line 241). Sourced from
  // the identity roster rather than presence: presence rows are now
  // agent_handle-only (opaque, not @-mentionable), while the roster carries
  // every identity's display name and isn't limited to who's online. Pure
  // derivation, passed down to ThreadWorkspace/Composer rather than computed
  // there.
  const knownAgentHandles = useMemo(() => {
    const handles = new Set<string>();
    const addHandle = (value: string | null | undefined) => {
      const normalized = (value || "").trim().toLowerCase();
      if (normalized) handles.add(normalized);
    };
    addHandle(state.agentName);
    (identityRoster ?? []).forEach((row) => addHandle(row.display_name));
    (threads ?? []).forEach((thread) => {
      addHandle(thread.created_by);
      addHandle(thread.last_message_author);
    });
    return Array.from(handles);
  }, [state.agentName, identityRoster, threads]);

  const milestones = useMemo(() => {
    if (!currentThread || !currentThreadDetail) return [];
    return buildTimelineMilestones(currentThread, currentThreadDetail.messages);
  }, [currentThread, currentThreadDetail]);

  // --- Presence + host heartbeat, every 15s (composable's `heartbeatTimer`).
  const sendHeartbeats = useCallback(() => {
    if (!state.agentName.trim()) return;
    heartbeatPresence.mutate({
      client_type: "browser",
      current_repo: state.repoFilter.trim() || currentThread?.repo || null,
      current_branch: state.branchFilter.trim() || currentThread?.branch || null,
      avatar: state.agentAvatar.trim() || defaultAvatarForAgent(state.agentName),
    });
    const normalizedAgent = state.agentName.trim().toLowerCase();
    if (!normalizedAgent) return;
    heartbeatHost.mutate({
      host_id: browserHostId,
      host_type: "browser",
      display_name: `${normalizedAgent} Browser`,
      capabilities: ["notify", "claim", "acknowledge", "open_thread_url"],
      metadata: {
        app_url: window.location.origin,
        client_id: browserHostId,
        current_thread_id: state.currentThreadId,
        user_agent: navigator.userAgent,
      },
      priority: 50,
    });
  }, [
    state.agentName,
    state.repoFilter,
    state.branchFilter,
    state.agentAvatar,
    state.currentThreadId,
    currentThread,
    heartbeatPresence,
    heartbeatHost,
    browserHostId,
  ]);

  // `sendHeartbeats` is recreated whenever its useMutation results hand back
  // a new wrapper object (react-query v5 does this on every render). Read it
  // through a ref so the interval below survives that churn instead of
  // clearing and firing an extra heartbeat on every re-render.
  const sendHeartbeatsRef = useRef(sendHeartbeats);
  useEffect(() => {
    sendHeartbeatsRef.current = sendHeartbeats;
  }, [sendHeartbeats]);

  useEffect(() => {
    sendHeartbeatsRef.current();
    const timer = window.setInterval(() => sendHeartbeatsRef.current(), PRESENCE_HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(timer);
    // Empty deps: this must run exactly once (mount) and on the interval,
    // never when sendHeartbeats itself is recreated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Session config: title + default identity, matching the composable's
  // `loadSessionConfig` (only seeds agentName/agentAvatar when the user has
  // never customized them — a raw localStorage read, same key the
  // WorkspaceProvider persists to, distinguishes "never set" from "set to
  // the fallback value"). Identity itself is no longer resolved here:
  // WorkspaceProvider seeds identityHandle/identityCredential synchronously
  // from localStorage at mount (identity.ts's readStoredIdentity — optimistic,
  // no network round trip, since the read that used to verify a stored
  // handle now closes behind proof this browser doesn't have yet pre-mint),
  // and the cold-open gate below renders <WelcomeScreen> when there is no
  // stored handle at all.
  useEffect(() => {
    const sessionConfig = sessionConfigQuery.data;
    if (!sessionConfig) return;
    document.title = sessionConfig.app_name;

    const hasStoredAgentName = Boolean(window.localStorage.getItem("agent-collab:agentName"));
    if (!hasStoredAgentName) {
      const effectiveAgentName = sessionConfig.default_agent_name || "agent";
      dispatch({ type: "SET_AGENT_NAME", value: effectiveAgentName });
      const hasStoredAvatar = Boolean(window.localStorage.getItem("agent-collab:agentAvatar"));
      if (!hasStoredAvatar) {
        dispatch({ type: "SET_AGENT_AVATAR", value: defaultAvatarForAgent(effectiveAgentName) });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionConfigQuery.data, dispatch]);

  // Drain any pending browser deliveries once at startup; the live-updates
  // socket triggers subsequent drains on `delivery.changed`.
  useEffect(() => {
    consumeBrowserDeliveries().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Bridge-surface poll, every 10s (composable's `bridgePollTimer`).
  useEffect(() => {
    const timer = window.setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ["bridge"] });
    }, BRIDGE_SURFACE_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [queryClient]);

  // --- applyTheme: resolve "system" via matchMedia and write the dataset
  // attribute the CSS's dual trigger reads; re-resolve on OS scheme changes
  // while the preference is "system".
  useEffect(() => {
    function applyTheme(): void {
      document.documentElement.dataset.theme = resolveTheme(state.themePreference);
    }
    applyTheme();
    if (state.themePreference !== "system" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [state.themePreference]);

  // --- Escape: close the modal first, else close the drawer.
  useEffect(() => {
    function handleKeydown(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      if (state.showNewThreadModal) {
        dispatch({ type: "CLOSE_NEW_THREAD_MODAL" });
        return;
      }
      if (state.drawerOpen) {
        dispatch({ type: "CLOSE_DRAWER" });
      }
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, [state.showNewThreadModal, state.drawerOpen, dispatch]);

  // --- URL <-> selection sync. `useUrlThreadState`/`useSelectThread` are the
  // only two doors onto `?thread=&message=`; SELECT_THREAD stays the single
  // side-effect site (context.tsx), this just mirrors it onto the URL and
  // vice versa.
  const lastKnownUrlThreadRef = useRef<string | null>(null);
  const firstReflectRef = useRef(true);

  // A `?thread=` deep link wins over anything else, once, on mount.
  useEffect(() => {
    if (urlThreadState.threadId) {
      lastKnownUrlThreadRef.current = urlThreadState.threadId;
      selectThread(urlThreadState.threadId, urlThreadState.messageId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reflect the current selection into the URL. Skips its first run (mount)
  // so it doesn't clobber the deep-link bootstrap above before that
  // dispatch has landed.
  useEffect(() => {
    if (firstReflectRef.current) {
      firstReflectRef.current = false;
      return;
    }
    lastKnownUrlThreadRef.current = state.currentThreadId;
    urlThreadState.setThreadTarget(state.currentThreadId, state.targetMessageId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentThreadId, state.targetMessageId]);

  // External URL changes (back/forward, a pasted link) drive selection too.
  useEffect(() => {
    if (urlThreadState.threadId === lastKnownUrlThreadRef.current) return;
    lastKnownUrlThreadRef.current = urlThreadState.threadId;
    if (urlThreadState.threadId) {
      selectThread(urlThreadState.threadId, urlThreadState.messageId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlThreadState.threadId]);

  // Post a read receipt when the open thread's detail loads, matching the
  // composable's `loadThread` (useAgentCollabWorkspace.ts ~line 522). The
  // reducer's SELECT_THREAD already zeroes unread locally; this persists it
  // server-side so unread doesn't resurrect on the next threads refetch.
  useEffect(() => {
    if (!state.agentName.trim()) return;
    if (!currentThreadDetail || currentThreadDetail.thread.id !== state.currentThreadId) return;
    const messages = currentThreadDetail.messages;
    if (messages.length === 0) return;
    markRead.mutate(messages[messages.length - 1].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentThreadDetail, state.currentThreadId, state.agentName]);

  // Auto-select the first visible thread when nothing is selected yet (no
  // deep link on initial load), matching the composable's onMounted fallback.
  useEffect(() => {
    if (state.currentThreadId) return;
    if (!threads || threads.length === 0) return;
    const visible = filteredThreads(threads, state.currentView, state.identityHandle);
    if (visible[0]) {
      selectThread(visible[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, state.currentThreadId, state.currentView, state.identityHandle]);

  // WelcomeScreen's onMinted: it already wrote both localStorage keys itself
  // (its test mounts it standalone, with no WorkspaceProvider to do that for
  // it), so this only needs to bring the in-memory state up to date. Once
  // identityHandle is set the cold-open gate below stops rendering
  // <WelcomeScreen> and the app shell mounts.
  const handleMinted = useCallback(
    (identity: Identity) => {
      dispatch({ type: "SET_IDENTITY_HANDLE", value: identity.handle });
      dispatch({ type: "SET_IDENTITY_CREDENTIAL", value: identity.credential });
    },
    [dispatch],
  );

  // --- Cold-open gate. No stored handle at all means there is nothing to
  // enter the app as -- render the mint-first door instead of the shell. A
  // stored handle with no credential (the upgrade case) and a stored
  // handle+credential both pass through here: the difference between them is
  // invisible at this layer, it's all in what client.ts's onCredentialIssued
  // /onUnauthorized do with the first real request. This has to come after
  // every hook above (rules of hooks: the shell's queries/effects run every
  // render regardless of the gate, harmlessly unauthenticated pre-mint —
  // only the JSX branches).
  if (!state.identityHandle) {
    return <WelcomeScreen onMinted={handleMinted} />;
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      {sessionConfigQuery.data?.anon_read && (
        <div
          role="status"
          className="shrink-0 border-b border-border bg-muted px-4 py-1.5 text-center text-xs text-muted-foreground"
        >
          This room is viewable by anyone who can reach it — writing still requires a held identity.
        </div>
      )}
      <div
        className={cn(
          "grid flex-1 grid-rows-[56px_1fr] overflow-hidden",
          state.drawerOpen ? "grid-cols-[72px_1fr_360px]" : "grid-cols-[72px_1fr_56px]",
        )}
      >
        <header className="col-span-3 flex items-center justify-between border-b border-border px-4">
          <div className="flex items-baseline gap-3">
            <span className="font-mono text-base font-bold">Greenroom</span>
            <span className="text-xs text-muted-foreground">{connectionStatus}</span>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex -space-x-1.5">
              {topPresence.map((member) => {
                // member.agent_handle is opaque (agt_...) and must never reach
                // the UI as text; resolve it through the identity roster for
                // what's actually shown to a human. The roster row can
                // legitimately not exist yet (a brand-new identity's first
                // heartbeat, before the roster invalidation this fires
                // — lib/useLiveUpdates.ts, useHeartbeatPresence — has been
                // fetched), so the fallback is an explicitly-provisional
                // placeholder, never a fragment of the handle itself.
                const displayName = displayNameByHandle.get(member.agent_handle) ?? null;
                return (
                  <Avatar
                    key={member.agent_handle}
                    label={
                      member.avatar || (displayName ? defaultAvatarForAgent(displayName) : PENDING_IDENTITY_AVATAR)
                    }
                    title={`${displayName ?? PENDING_IDENTITY_LABEL} • ${member.status}`}
                    className="ring-2 ring-background"
                  />
                );
              })}
            </div>
            <Button variant="outline" size="sm" onClick={() => dispatch({ type: "TOGGLE_THEME" })}>
              {THEME_LABEL[state.themePreference]}
            </Button>
            <Button size="sm" onClick={() => dispatch({ type: "OPEN_NEW_THREAD_MODAL" })}>
              <IconPlus size={16} stroke={1.8} />
              New Thread
            </Button>
          </div>
        </header>

        <nav className="row-start-2 border-r border-border">
          <GlobalRail />
        </nav>

        <main className="row-start-2 grid grid-cols-[340px_1fr] overflow-hidden">
          <div className="overflow-hidden border-r border-border">
            <ThreadInboxPane />
          </div>
          {/* `relative` keeps the workspace's sr-only elements in this pane's scroll; without it
              they are placed against the page and stretch it past the shell. */}
          <div className="relative overflow-y-auto p-6">
            <ThreadWorkspace additionalKnownAgentHandles={knownAgentHandles} />
          </div>
        </main>

        <aside className="row-start-2 overflow-hidden border-l border-border">
          <ContextDrawer milestones={milestones} />
        </aside>
      </div>

      <NotificationTray />
      <NewThreadModal />
    </div>
  );
}
