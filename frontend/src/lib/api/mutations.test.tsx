import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { WorkspaceProvider } from "@/state/workspace/context";
import { useDecideThread } from "./mutations";

function buildWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <WorkspaceProvider>{children}</WorkspaceProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  };
}

describe("useDecideThread", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  test("invalidates the thread's lineage, which the decision itself rewrites", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "t1" }), { status: 200 })),
    );

    const { result } = renderHook(() => useDecideThread("t1"), { wrapper: buildWrapper(queryClient) });
    result.current.mutate({ message_id: "m1" });

    await waitFor(() => {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["thread-lineage", "t1"] });
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["thread", "t1"] });
  });
});
