import { useEffect } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { useWorkspace } from "@/state/workspace/context";
import { ContextDrawer } from "./ContextDrawer";

// Persisted identity fields leak between tests in this file otherwise.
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
  return renderWithProviders(<OpenedTo tab={tab} />);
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

// --- The rename has to reach the server. Nothing in the browser called
// POST /identities/{handle}/claim before this, so the drawer's Agent name field
// renamed a local label only: every message stayed signed with the minted name,
// and mentionBadges compared @mentions against the local one.

function OpenedWithIdentity({ handle }: { handle: string | null }) {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    dispatch({ type: "OPEN_DRAWER", tab: "session" });
    dispatch({ type: "SET_IDENTITY_HANDLE", value: handle });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ContextDrawer />;
}

function renderSessionWithIdentity(handle: string | null = "agt_1111111111111111") {
  return renderWithProviders(<OpenedWithIdentity handle={handle} />);
}

describe("ContextDrawer identity claim", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  test("saving claims the typed name against the handle and reflects the server's answer", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          handle: "agt_1111111111111111",
          display_name: "wren",
          avatar: "🪡",
          provisional: false,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderSessionWithIdentity();

    const nameInput = screen.getByLabelText(/agent name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Wren");
    await user.click(screen.getByRole("button", { name: /save name and avatar/i }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("@wren"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/identities/agt_1111111111111111/claim");
    expect(JSON.parse(init.body as string).display_name).toBe("Wren");
    expect(init.headers.get("X-Identity-Handle")).toBe("agt_1111111111111111");
    // The server normalizes; the local copy is what mentionBadges compares
    // against, so it has to follow rather than keep what was typed.
    expect(nameInput).toHaveValue("wren");
  });

  test("a name held by another identity is refused visibly and the field is left alone", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ detail: "'wren' is already held by another identity. Pick another name." }),
        { status: 409 },
      ),
    ));
    renderSessionWithIdentity();

    const nameInput = screen.getByLabelText(/agent name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "wren");
    await user.click(screen.getByRole("button", { name: /save name and avatar/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/already held/i));
    expect(nameInput).toHaveValue("wren");
  });

  test("an unmentionable name is refused visibly", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "'wren!' cannot be mentioned." }), { status: 400 }),
    ));
    renderSessionWithIdentity();

    const nameInput = screen.getByLabelText(/agent name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "wren!");
    await user.click(screen.getByRole("button", { name: /save name and avatar/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/cannot be mentioned/i));
  });

  test("with no handle yet it says so instead of posting nowhere", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderSessionWithIdentity(null);

    await user.click(screen.getByRole("button", { name: /save name and avatar/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/no identity yet/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
