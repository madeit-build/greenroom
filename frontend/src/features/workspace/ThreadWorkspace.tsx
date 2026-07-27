import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/lib/format";
import { useThread } from "@/lib/api/queries";
import { useResolveThread } from "@/lib/api/mutations";
import { useWorkspace } from "@/state/workspace/context";
import { MessageCard } from "./MessageCard";
import { Composer } from "./Composer";
import { decisionLensSummary, lensMessages, workflowSignal } from "./selectors";

function addHandle(handles: Set<string>, value: string | null | undefined): void {
  const normalized = (value || "").trim().toLowerCase();
  if (normalized) handles.add(normalized);
}

export interface ThreadWorkspaceProps {
  // App-level known handles beyond this thread's own participants — presence
  // roster + every thread's authors, per the Vue composable's broader
  // `knownAgentHandles` (it folds in `usePresence()` and all `useThreads()`
  // authors, not just the current thread's). Merged with this component's own
  // thread-local derivation so mentions of globally-known-but-not-yet-in-this-
  // thread agents still highlight + chip correctly. A pure derivation: no
  // fetching happens here.
  additionalKnownAgentHandles?: string[];
}

export function ThreadWorkspace({ additionalKnownAgentHandles = [] }: ThreadWorkspaceProps = {}) {
  const { state, dispatch } = useWorkspace();
  const { currentThreadId, targetMessageId, decisionLens, agentName, messageForm } = state;

  const threadQuery = useThread(currentThreadId);
  const thread = threadQuery.data?.thread ?? null;
  const messages = useMemo(() => threadQuery.data?.messages ?? [], [threadQuery.data]);

  const parentThreadId = thread?.parent_thread_id ?? null;
  const parentQuery = useThread(parentThreadId);
  const parentThread = parentQuery.data?.thread ?? null;
  const sourceMessage = useMemo(
    () => parentQuery.data?.messages.find((message) => message.id === thread?.source_message_id) ?? null,
    [parentQuery.data, thread?.source_message_id],
  );

  const resolveThread = useResolveThread(currentThreadId ?? "");

  const knownAgentHandles = useMemo(() => {
    const handles = new Set<string>();
    addHandle(handles, agentName);
    additionalKnownAgentHandles.forEach((handle) => addHandle(handles, handle));
    if (thread) {
      addHandle(handles, thread.created_by);
      addHandle(handles, thread.last_message_author);
    }
    messages.forEach((message) => addHandle(handles, message.author));
    parentQuery.data?.messages.forEach((message) => addHandle(handles, message.author));
    return Array.from(handles);
  }, [agentName, additionalKnownAgentHandles, thread, messages, parentQuery.data]);

  const lens = lensMessages(messages, decisionLens);
  const summary = decisionLensSummary(decisionLens, lens.length);

  if (!thread) {
    return (
      <div className="empty-state large flex flex-col items-center justify-center gap-2 py-16">
        <p className="font-bold">No thread selected.</p>
        <p className="text-muted-foreground">Pick a thread from the inbox or start a new one.</p>
      </div>
    );
  }

  const signal = workflowSignal(thread, agentName);

  function handleResolve(): void {
    resolveThread.mutate({ resolution_note: messageForm.details.trim() || "Resolved from workspace." });
  }

  function handleOpenDrawerMap(): void {
    dispatch({ type: "OPEN_DRAWER", tab: "map" });
  }

  return (
    <div className="workspace-content flex flex-col gap-6">
      <header className="thread-header flex items-start justify-between gap-4">
        <div className="thread-header-copy flex flex-col gap-2">
          <div className="thread-status-line flex items-center gap-2">
            <p className="pane-eyebrow text-xs text-muted-foreground">{thread.repo || "Engineering"}</p>
            <p className="text-xs text-muted-foreground">•</p>
            <p className="text-xs text-muted-foreground">
              {relativeTime(thread.latest_message_at || thread.updated_at)}
            </p>
          </div>
          <h2 className="text-2xl font-bold">{thread.topic}</h2>
          <p>{thread.summary}</p>

          {parentThread ? (
            <div className="thread-context-banner flex items-start justify-between gap-4 border border-border p-3">
              <div className="thread-context-copy flex flex-col gap-0.5">
                <p className="thread-context-label text-xs">Follow-up thread</p>
                <p className="font-bold">{parentThread.topic || "parent thread"}</p>
                {sourceMessage ? (
                  <p className="text-sm">
                    split from “{sourceMessage.summary || sourceMessage.action_requested || "source message"}”
                  </p>
                ) : null}
              </div>
              <p className="thread-context-time text-xs">
                {relativeTime(sourceMessage?.created_at || thread.created_at)}
              </p>
            </div>
          ) : null}

          <div className="thread-header-meta flex flex-wrap items-center gap-2">
            <Badge variant="light" data-tone={signal.tone} className="thread-pill">
              {signal.label}
            </Badge>
            {thread.tags.map((tag) => (
              <Badge key={tag} variant="outline" className="thread-pill neutral">
                {tag}
              </Badge>
            ))}
            {thread.branch ? (
              <Badge variant="outline" className="thread-pill neutral">
                {thread.branch}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="thread-header-actions flex gap-2">
          <Button variant="outline" onClick={handleOpenDrawerMap}>
            Thread Map
          </Button>
          <Button variant="outline" onClick={handleResolve} disabled={resolveThread.isPending}>
            Resolve
          </Button>
        </div>
      </header>

      <div className="thread-stream flex flex-col gap-6">
        {decisionLens !== "all" ? (
          <div className={`lens-summary-card lens-${decisionLens} flex items-center justify-between gap-4 border border-border p-4`}>
            <div>
              <p className="pane-eyebrow text-xs text-muted-foreground">Decision Lens</p>
              <p className="font-bold">{summary.label}</p>
              <p className="text-sm">{summary.description}</p>
            </div>
            <p className="lens-summary-count">{summary.countLabel}</p>
          </div>
        ) : null}

        <div className="message-feed flex flex-col gap-4">
          {lens.map((message) => (
            <MessageCard
              key={message.id}
              message={message}
              thread={thread}
              knownAgentHandles={knownAgentHandles}
              targeted={targetMessageId === message.id}
            />
          ))}
        </div>

        <Composer
          threadId={thread.id}
          knownAgentHandles={knownAgentHandles}
          threadDecided={Boolean(thread.decision_message_id)}
        />
      </div>
    </div>
  );
}
