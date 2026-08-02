import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { IDENTITY_CREDENTIAL_KEY, IDENTITY_HANDLE_KEY } from "@/identity";
import { apiFetch } from "@/lib/api/client";
import { WorkspaceProvider, useIdentity } from "./context";

// WorkspaceProvider is the one place client.ts's onCredentialIssued/
// onUnauthorized registrations meet the localStorage identity keys and React
// state -- client.ts itself stays dependency-light (see its doc comment) and
// only knows to call whatever is registered here. These tests drive that
// wiring the way it actually fires in production: through a real apiFetch()
// call against a mocked response, not by reaching into client.ts's private
// listener variable.

function Probe() {
  const identity = useIdentity();
  return (
    <div>
      <span data-testid="handle">{identity.handle ?? "none"}</span>
      <span data-testid="credential">{identity.credential ?? "none"}</span>
    </div>
  );
}

describe("WorkspaceProvider identity wiring", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("seeds identityHandle/identityCredential synchronously from localStorage at mount", () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_stored");

    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );

    expect(screen.getByTestId("handle")).toHaveTextContent("agt_1111111111111111");
    expect(screen.getByTestId("credential")).toHaveTextContent("grt_stored");
  });

  test("a credential issued on a first-use-claim request is persisted and reflected in useIdentity()", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    expect(screen.getByTestId("credential")).toHaveTextContent("none");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: "T1" }), {
          status: 200,
          headers: { "X-Identity-Credential-Issued": "grt_issued" },
        }),
      ),
    );
    await act(async () => {
      await apiFetch("/threads", { identity: { handle: "agt_1111111111111111", credential: null } });
    });

    expect(screen.getByTestId("credential")).toHaveTextContent("grt_issued");
    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBe("grt_issued");
  });

  test("a 401 from a request that sent a token clears the identity everywhere", async () => {
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_dead");
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    expect(screen.getByTestId("handle")).toHaveTextContent("agt_1111111111111111");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "nope" }), { status: 401 })));
    await act(async () => {
      await apiFetch("/threads", { identity: { handle: "agt_1111111111111111", credential: "grt_dead" } }).catch(
        () => {},
      );
    });

    expect(screen.getByTestId("handle")).toHaveTextContent("none");
    expect(screen.getByTestId("credential")).toHaveTextContent("none");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBeNull();
    expect(window.localStorage.getItem(IDENTITY_CREDENTIAL_KEY)).toBeNull();
  });

  test("a 401 from a credential-less request leaves a stored identity alone", async () => {
    // Only possible pre-credential (an anonymous read under ANON_READ) --
    // must not wipe a handle+credential pair that was never sent.
    window.localStorage.setItem(IDENTITY_HANDLE_KEY, "agt_1111111111111111");
    window.localStorage.setItem(IDENTITY_CREDENTIAL_KEY, "grt_alive");
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "nope" }), { status: 401 })));
    await act(async () => {
      await apiFetch("/threads").catch(() => {});
    });

    expect(screen.getByTestId("handle")).toHaveTextContent("agt_1111111111111111");
    expect(screen.getByTestId("credential")).toHaveTextContent("grt_alive");
    expect(window.localStorage.getItem(IDENTITY_HANDLE_KEY)).toBe("agt_1111111111111111");
  });
});
