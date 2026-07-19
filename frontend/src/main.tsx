import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
// theme/tailwind.css is the shadcn shell's sole theme stylesheet: it already
// carries the blueprint grid + dark overrides that theme/brand.css provides
// for the Mantine seams, expressed via the shadcn semantic vars instead of
// Mantine's --mantine-color-body. Importing both here would have the two
// files' `body {}` rules race on specificity, and brand.css's rule reads a
// Mantine CSS variable that no longer exists once MantineProvider is gone
// from this tree — so brand.css stays scoped to the Mantine seams only,
// wherever their own tests mount MantineProvider directly.
import "./theme/tailwind.css";

import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceProvider } from "./state/workspace/context";
import App from "./App";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 5_000 } },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <WorkspaceProvider>
          <TooltipProvider>
            <App />
          </TooltipProvider>
        </WorkspaceProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
