import { useEffect } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { theme } from "@/theme/theme";
import { WorkspaceProvider, useWorkspace } from "@/state/workspace/context";
import { ContextDrawer } from "./ContextDrawer";

// The test env's localStorage is file-backed (see vite.config.ts) and
// survives across runs, unlike jsdom's normal in-memory Storage — clear it
// so persisted identity fields from a previous run don't leak in.
beforeEach(() => window.localStorage.clear());

// Opens the drawer to a given tab before ContextDrawer mounts, standing in
// for whatever seam A control eventually dispatches OPEN_DRAWER at runtime.
function OpenedTo({ tab }: { tab?: "map" | "session" | "lenses" | "artifacts" | "bridge" | "insights" }) {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    dispatch({ type: "OPEN_DRAWER", tab });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ContextDrawer />;
}

function renderDrawer(tab?: "map" | "session" | "lenses" | "artifacts" | "bridge" | "insights") {
  const queryClient = new QueryClient();
  return render(
    <MantineProvider theme={theme}>
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <OpenedTo tab={tab} />
        </WorkspaceProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe("ContextDrawer tab switching", () => {
  test("defaults to the Thread Map panel", () => {
    renderDrawer();
    expect(screen.getByRole("heading", { name: "Thread Map" })).toBeInTheDocument();
  });

  test("clicking the Session tab switches the panel", async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.click(screen.getByRole("tab", { name: /session/i }));
    expect(screen.getByRole("heading", { name: "Session" })).toBeInTheDocument();
  });

  test("clicking the Lenses tab renders the lens list", async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.click(screen.getByRole("tab", { name: /lenses/i }));
    expect(screen.getByRole("heading", { name: "Decision Lenses" })).toBeInTheDocument();
    expect(screen.getByText("All")).toBeInTheDocument();
  });

  test("clicking the Artifacts tab shows the empty state when no thread is selected", async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.click(screen.getByRole("tab", { name: /artifacts/i }));
    expect(screen.getByText("No artifacts yet.")).toBeInTheDocument();
  });

  test("the Insights tab shows a placeholder", async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.click(screen.getByRole("tab", { name: /insights/i }));
    expect(screen.getByText(/insights coming soon/i)).toBeInTheDocument();
  });
});

describe("ContextDrawer identity form", () => {
  test("editing the agent name field updates the session state", async () => {
    const user = userEvent.setup();
    renderDrawer("session");
    const nameInput = screen.getByLabelText(/agent name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "wren");
    expect(nameInput).toHaveValue("wren");
  });

  test("editing the avatar field updates the session state", async () => {
    const user = userEvent.setup();
    renderDrawer("session");
    const avatarInput = screen.getByLabelText(/avatar/i);
    await user.clear(avatarInput);
    await user.type(avatarInput, "WR");
    expect(avatarInput).toHaveValue("WR");
  });

  test("editing the auth token field updates the session state", async () => {
    const user = userEvent.setup();
    renderDrawer("session");
    const tokenInput = screen.getByLabelText(/auth token/i);
    await user.clear(tokenInput);
    await user.type(tokenInput, "secret");
    expect(tokenInput).toHaveValue("secret");
  });
});
