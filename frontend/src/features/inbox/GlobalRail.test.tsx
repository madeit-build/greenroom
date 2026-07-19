import { describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { theme } from "@/theme/theme";
import { GlobalRail } from "./GlobalRail";

const dispatch = vi.fn();
let currentView = "needs-input";

vi.mock("@/state/workspace/context", () => ({
  useWorkspace: () => ({ state: { currentView }, dispatch }),
}));

function renderRail() {
  return render(
    <MantineProvider theme={theme}>
      <GlobalRail />
    </MantineProvider>,
  );
}

describe("GlobalRail", () => {
  test("renders an icon button for each of the 5 view modes plus Settings", () => {
    renderRail();
    for (const label of ["Needs Input", "Recent", "Pending", "Resolved", "Archive", "Settings"]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
  });

  test("clicking a view mode dispatches SET_VIEW with that mode", async () => {
    const user = userEvent.setup();
    renderRail();
    await user.click(screen.getByLabelText("Pending"));
    expect(dispatch).toHaveBeenCalledWith({ type: "SET_VIEW", view: "pending" });
  });

  test("clicking Settings opens the drawer on the session tab", async () => {
    const user = userEvent.setup();
    renderRail();
    await user.click(screen.getByLabelText("Settings"));
    expect(dispatch).toHaveBeenCalledWith({ type: "OPEN_DRAWER", tab: "session" });
  });

  test("marks the current view's button as active", () => {
    currentView = "resolved";
    renderRail();
    expect(screen.getByLabelText("Resolved")).toHaveAttribute("data-active", "true");
    currentView = "needs-input";
  });
});
