// Port of frontend/src/components/ThreadInboxPane.vue.
import { useEffect, useMemo, useState } from "react";
import { IconAdjustmentsHorizontal, IconSearch } from "@tabler/icons-react";
import { useThreads } from "@/lib/api/queries";
import { useSelectThread, useWorkspace } from "@/state/workspace/context";
import type { ViewMode } from "@/types";
import { filteredThreads } from "./selectors";
import { ThreadCard } from "./ThreadCard";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";

const VIEW_TITLES: Record<ViewMode, string> = {
  "needs-input": "Needs My Input",
  recent: "Recent Threads",
  pending: "Pending Action",
  resolved: "Resolved Threads",
  archive: "Archive",
};

export function ThreadInboxPane() {
  const { state, dispatch } = useWorkspace();
  const selectThread = useSelectThread();

  const { data: threads } = useThreads({
    topic: state.searchQuery.trim(),
    repo: state.repoFilter.trim(),
    branch: state.branchFilter.trim(),
  });

  const visibleThreads = useMemo(
    () => filteredThreads(threads ?? [], state.currentView, state.agentName, state.identityHandle),
    [threads, state.currentView, state.agentName, state.identityHandle],
  );

  const hasActiveFilters = Boolean(state.searchQuery || state.repoFilter || state.branchFilter);
  const viewTitle = VIEW_TITLES[state.currentView];

  // Vue only re-queried on Enter (ThreadInboxPane.vue + App.vue's reload
  // handler), not per keystroke. Keep a local draft and commit it to
  // state.searchQuery (which drives useThreads) on Enter or blur.
  const [searchDraft, setSearchDraft] = useState(state.searchQuery);

  useEffect(() => {
    setSearchDraft(state.searchQuery);
  }, [state.searchQuery]);

  function commitSearch() {
    if (searchDraft !== state.searchQuery) {
      dispatch({ type: "SET_SEARCH_QUERY", value: searchDraft });
    }
  }

  function clearFilters() {
    setSearchDraft("");
    dispatch({ type: "SET_SEARCH_QUERY", value: "" });
    dispatch({ type: "SET_REPO_FILTER", value: "" });
    dispatch({ type: "SET_BRANCH_FILTER", value: "" });
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Inbox</p>
          <h2 className="text-xl font-semibold text-foreground">Workspaces</h2>
          <p className="text-sm text-muted-foreground">
            {viewTitle} · {visibleThreads.length} threads
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasActiveFilters && (
            <Button variant="subtle" size="xs" onClick={clearFilters}>
              Reset
            </Button>
          )}
          <button
            type="button"
            aria-label="Toggle filters"
            onClick={() => dispatch({ type: "TOGGLE_FILTERS_EXPANDED" })}
            className="flex h-8 w-8 items-center justify-center border border-transparent text-foreground hover:border-border hover:bg-muted"
          >
            <IconAdjustmentsHorizontal size={18} stroke={1.8} />
          </button>
        </div>
      </div>

      <div className="relative">
        <IconSearch
          size={18}
          stroke={1.8}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          name="thread-search"
          placeholder="Search threads..."
          value={searchDraft}
          onChange={(event) => setSearchDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitSearch();
          }}
          onBlur={commitSearch}
          className="pl-9"
        />
      </div>

      <Collapsible open={state.filtersExpanded}>
        <CollapsibleContent className="flex gap-2">
          <Input
            name="repo-filter"
            placeholder="repo"
            value={state.repoFilter}
            onChange={(event) => dispatch({ type: "SET_REPO_FILTER", value: event.currentTarget.value })}
          />
          <Input
            name="branch-filter"
            placeholder="branch"
            value={state.branchFilter}
            onChange={(event) => dispatch({ type: "SET_BRANCH_FILTER", value: event.currentTarget.value })}
          />
        </CollapsibleContent>
      </Collapsible>

      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-foreground">{viewTitle}</span>
        <span className="text-sm text-muted-foreground">{visibleThreads.length}</span>
      </div>

      <ScrollArea className="flex-1">
        <div className="flex flex-col gap-2 pr-2">
          {visibleThreads.map((thread) => (
            <ThreadCard
              key={thread.id}
              thread={thread}
              active={thread.id === state.currentThreadId}
              unreadCount={state.unread[thread.id] ?? 0}
              currentAgentName={state.agentName}
              currentIdentityHandle={state.identityHandle}
              onSelect={() => selectThread(thread.id)}
            />
          ))}
          {visibleThreads.length === 0 && (
            <div className="flex flex-col items-center gap-1 py-12">
              <p className="font-semibold text-foreground">No threads in this view.</p>
              <p className="text-sm text-muted-foreground">Try another mode or widen the search.</p>
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
