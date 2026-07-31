import { afterEach, describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { Composer } from "./Composer";

const sendMessageMock = vi.fn();

vi.mock("@/lib/api/mutations", () => ({
  useSendMessage: vi.fn(() => ({ mutate: sendMessageMock, isPending: false })),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function renderComposer() {
  renderWithProviders(<Composer threadId="t1" knownAgentHandles={["wren", "dex"]} />);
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

    const action = screen.getByPlaceholderText("action requested") as HTMLInputElement;
    await user.click(action);
    await user.type(action, "hello world");
    action.setSelectionRange(5, 5);

    await user.click(screen.getByTestId("mention-insert-all"));

    expect(action.value).toBe("hello @all world");
  });

  test("Clear button resets the message form", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={[]} />);

    const details = screen.getByPlaceholderText("details") as HTMLTextAreaElement;
    await user.type(details, "something");
    expect(details.value).toBe("something");

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(details.value).toBe("");
  });

  test("a decided thread offers no send affordance and says why", () => {
    renderWithProviders(<Composer threadId="t1" knownAgentHandles={[]} threadDecided />);

    expect(screen.queryByRole("button", { name: "Send Update" })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("details")).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-locked").textContent).toMatch(/decided/i);
    expect(screen.getByTestId("composer-locked").textContent).toMatch(/split a new thread/i);
  });

  test("the summary field is gone", () => {
    renderComposer();
    expect(screen.queryByPlaceholderText("summary")).not.toBeInTheDocument();
  });

  test("the intent control is dimmed and says so until a mention exists", () => {
    renderComposer();
    expect(screen.getByText(/applies when you @mention someone/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /question/i })).toBeDisabled();
  });

  test("fyi stays visibly selected while dimmed", () => {
    renderComposer();
    expect(screen.getByRole("radio", { name: /fyi/i })).toBeChecked();
  });

  test("typing a mention enables the control and names the target", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.type(screen.getByPlaceholderText("details"), "@dex can you look");
    expect(screen.getByText(/wakes @dex/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /question/i })).toBeEnabled();
  });

  test("handoff is disabled for a broadcast", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.type(screen.getByPlaceholderText("details"), "@all heads up");
    expect(screen.getByRole("radio", { name: /handoff/i })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /question/i })).toBeEnabled();
  });

  test("removing the mention resets the value to fyi", async () => {
    const user = userEvent.setup();
    renderComposer();
    const details = screen.getByPlaceholderText("details");
    await user.type(details, "@dex look");
    await user.click(screen.getByRole("radio", { name: /question/i }));
    await user.clear(details);
    await user.type(details, "never mind");
    expect(screen.getByRole("radio", { name: /fyi/i })).toBeChecked();
  });

  test("the sent body carries the selected intent", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.type(screen.getByPlaceholderText("details"), "@dex can you look");
    await user.click(screen.getByRole("radio", { name: /question/i }));
    await user.click(screen.getByRole("button", { name: /send/i }));
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "question", details: "@dex can you look" }),
      expect.anything(),
    );
  });

  test("a message with no mention sends as fyi", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.type(screen.getByPlaceholderText("details"), "just a note");
    await user.click(screen.getByRole("button", { name: /send/i }));
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "fyi" }),
      expect.anything(),
    );
  });
});
