import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WelcomeScreen } from "./WelcomeScreen";

// Mounted with no providers at all -- WelcomeScreen is the one screen that
// must work before any of QueryClientProvider/WorkspaceProvider/router
// exist to wrap it, since it is what a completely fresh browser sees.

describe("WelcomeScreen", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  test("minting stores the credential and hands the identity up", async () => {
    const user = userEvent.setup();
    const onMinted = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            handle: "agt_1",
            display_name: "timmy",
            avatar: "T",
            provisional: false,
            created_at: "2026-08-01T00:00:00Z",
            credential: "grt_once",
          }),
          { status: 200 },
        ),
      ),
    );

    render(<WelcomeScreen onMinted={onMinted} />);
    await user.type(screen.getByLabelText(/name/i), "timmy");
    await user.click(screen.getByRole("button", { name: /enter/i }));

    await waitFor(() =>
      expect(onMinted).toHaveBeenCalledWith(expect.objectContaining({ handle: "agt_1", credential: "grt_once" })),
    );
    expect(window.localStorage.getItem("agent-collab:identityHandle")).toBe("agt_1");
    expect(window.localStorage.getItem("agent-collab:identityCredential")).toBe("grt_once");
  });

  test("the credential is never rendered", () => {
    render(<WelcomeScreen onMinted={() => {}} />);
    expect(screen.queryByText(/grt_/)).not.toBeInTheDocument();
  });

  test("a name held by another identity is refused visibly", async () => {
    const user = userEvent.setup();
    const onMinted = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "'wren' is already held by another identity. Pick another name." }), {
          status: 409,
        }),
      ),
    );

    render(<WelcomeScreen onMinted={onMinted} />);
    await user.type(screen.getByLabelText(/name/i), "wren");
    await user.click(screen.getByRole("button", { name: /enter/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/already held/i));
    expect(onMinted).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("agent-collab:identityHandle")).toBeNull();
  });

  test("the Enter button is disabled until a name is typed", () => {
    render(<WelcomeScreen onMinted={() => {}} />);
    expect(screen.getByRole("button", { name: /enter/i })).toBeDisabled();
  });
});
