import { afterEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { theme } from "@/theme/theme";
import { WorkspaceProvider } from "@/state/workspace/context";
import { Composer } from "./Composer";

vi.mock("@/lib/api/mutations", () => ({
  useSendMessage: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function renderWithProviders(ui: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MantineProvider theme={theme}>
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>{ui}</WorkspaceProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe("Composer", () => {
  test("typing @wr in the details field surfaces the wren suggestion, not dex", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={["wren", "dex"]} />);

    const details = screen.getByPlaceholderText("details");
    await user.click(details);
    await user.type(details, "@wr");

    expect(screen.getByTestId("mention-suggestion-wren")).toBeInTheDocument();
    expect(screen.queryByTestId("mention-suggestion-dex")).not.toBeInTheDocument();
  });

  test("selecting a suggestion splices the mention token at the caret in the focused field", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={["wren", "dex"]} />);

    const details = screen.getByPlaceholderText("details") as HTMLTextAreaElement;
    await user.click(details);
    await user.type(details, "@wr");
    await user.click(screen.getByTestId("mention-suggestion-wren"));

    // The caret sits right after the typed "@wr" (end of field); insertMention
    // splices the full "@wren" token there, matching the Vue composer exactly
    // (it does not retroactively remove the partial query text).
    expect(details.value).toBe("@wr @wren");
  });

  test("clicking a permanent mention chip inserts it at the caret of the active field", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={["wren"]} />);

    const summary = screen.getByPlaceholderText("summary") as HTMLInputElement;
    await user.click(summary);
    await user.type(summary, "hello world");
    summary.setSelectionRange(5, 5);

    await user.click(screen.getByTestId("mention-insert-all"));

    expect(summary.value).toBe("hello @all world");
  });

  test("Clear button resets the message form", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={[]} />);

    const summary = screen.getByPlaceholderText("summary") as HTMLInputElement;
    await user.type(summary, "something");
    expect(summary.value).toBe("something");

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(summary.value).toBe("");
  });
});
