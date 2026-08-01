import { useThreadLineage } from "@/lib/api/queries";
import { useSelectThread } from "@/state/workspace/context";

export interface LineagePanelProps {
  threadId: string;
}

export function LineagePanel({ threadId }: LineagePanelProps) {
  const { data, isLoading, isError } = useThreadLineage(threadId);
  const selectThread = useSelectThread();

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading lineage...</p>;
  if (isError || !data) {
    // "Stands alone" is a claim about the graph; a failed read cannot make it.
    return <p className="text-sm text-muted-foreground">Could not load this thread's lineage.</p>;
  }
  if (!data.ancestors.length && !data.children.length) {
    return <p className="text-sm text-muted-foreground">This thread stands alone.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {data.ancestors.length ? (
        <div>
          <p className="text-xs uppercase text-muted-foreground">Came from</p>
          <ul className="flex flex-col gap-1">
            {data.ancestors.map((entry) => (
              <li key={entry.id}>
                <button className="text-left text-sm underline" onClick={() => selectThread(entry.id, null)}>
                  {entry.topic}
                </button>
                {entry.supersedes ? <span className="ml-2 text-xs text-muted-foreground">superseded</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {data.children.length ? (
        <div>
          <p className="text-xs uppercase text-muted-foreground">Split off</p>
          <ul className="flex flex-col gap-1">
            {data.children.map((entry) => (
              <li key={entry.id}>
                <button className="text-left text-sm underline" onClick={() => selectThread(entry.id, null)}>
                  {entry.topic}
                </button>
                {entry.supersedes ? <span className="ml-2 text-xs text-muted-foreground">supersedes this</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
