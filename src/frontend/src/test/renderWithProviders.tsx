// Wraps a component in everything the app shell provides above the router
// (TooltipProvider, WorkspaceProvider, QueryClientProvider), plus a
// MemoryRouter since tests don't have a real browser location. Use this for
// the App shell and any seam component under it.
import type { ReactElement, ReactNode } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceProvider } from "@/state/workspace/context";

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
}

function AllProviders({ children }: { children: ReactNode }) {
  const queryClient = createTestQueryClient();
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <WorkspaceProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </WorkspaceProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

export function renderWithProviders(ui: ReactElement): RenderResult {
  return render(ui, { wrapper: AllProviders });
}
