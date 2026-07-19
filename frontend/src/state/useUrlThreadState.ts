import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

export interface UrlThreadState {
  threadId: string | null;
  messageId: string | null;
  setThreadTarget: (threadId: string | null, messageId?: string | null) => void;
}

export function useUrlThreadState(): UrlThreadState {
  const [searchParams, setSearchParams] = useSearchParams();
  const threadId = searchParams.get("thread");
  const messageId = searchParams.get("message");

  const setThreadTarget = useCallback(
    (nextThreadId: string | null, nextMessageId: string | null = null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextThreadId) next.set("thread", nextThreadId);
          else next.delete("thread");
          if (nextMessageId) next.set("message", nextMessageId);
          else next.delete("message");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  return { threadId, messageId, setThreadTarget };
}
