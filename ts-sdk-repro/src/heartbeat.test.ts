import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };

// Config is read at import time, so each case needs a fresh module graph built
// against the environment that case is describing. The heartbeat loop stamps
// every request with a resolved handle, so that fresh graph's identity module
// must hold one before the loop starts. Set it directly rather than resolving:
// a name is no longer configuration, and going through the slot would pull the
// identity file into a test about heartbeat intervals.
async function loadHeartbeat(env: Record<string, string | undefined>) {
  process.env = { ...ORIGINAL_ENV, ...env };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[name];
    }
  }
  vi.resetModules();
  const { setResolvedIdentity } = await import("./identity.js");
  setResolvedIdentity({
    handle: "agt_0000000000000000",
    displayName: "dex",
    avatar: null
  });
  return import("./heartbeat.js");
}

function stubFetch() {
  const calls = vi.fn(async (url: string | URL, _init?: RequestInit) => {
    if (String(url).endsWith("/identities")) {
      return new Response(
        JSON.stringify([{ handle: "agt_0000000000000000", display_name: "dex", avatar: null }]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", calls);
  return calls;
}

function hostRegistration(calls: ReturnType<typeof stubFetch>): Record<string, unknown> | null {
  const call = calls.mock.calls.find(([url]) => String(url).includes("/hosts/heartbeat"));
  return call ? (JSON.parse(String(call[1]?.body)) as Record<string, unknown>) : null;
}

async function registeredCapabilities(env: Record<string, string | undefined>): Promise<unknown> {
  const calls = stubFetch();
  const { startHeartbeatLoop, stopHeartbeatLoop } = await loadHeartbeat(env);

  startHeartbeatLoop();
  await vi.waitFor(() => {
    expect(hostRegistration(calls)).not.toBeNull();
  });
  stopHeartbeatLoop();

  return hostRegistration(calls)?.capabilities;
}

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("host registration capabilities", () => {
  // Advertising claim and acknowledge is what makes routing pick this host, and
  // a pending row is scoped to the host it was written for. A host whose poll
  // loop never starts must not be selectable, or the message is queued against
  // it forever.
  it("advertises notify only when the host cannot deliver a channel wake", async () => {
    expect(await registeredCapabilities({ AGENT_COLLAB_MCP_CHANNEL_ENABLED: "false" })).toEqual(["notify"]);
  });

  it("advertises notify only when the channel flag is absent", async () => {
    expect(await registeredCapabilities({ AGENT_COLLAB_MCP_CHANNEL_ENABLED: undefined })).toEqual(["notify"]);
  });

  it("advertises the consuming capabilities once the host has opted in", async () => {
    expect(await registeredCapabilities({ AGENT_COLLAB_MCP_CHANNEL_ENABLED: "true" })).toEqual([
      "notify",
      "claim",
      "acknowledge"
    ]);
  });

  // An operator naming the capabilities explicitly would otherwise reintroduce
  // the same lost message, so the filter applies to their list as well and
  // keeps everything it does not gate.
  it("filters an operator-set list rather than honouring it verbatim", async () => {
    expect(
      await registeredCapabilities({
        AGENT_COLLAB_MCP_CHANNEL_ENABLED: "false",
        AGENT_COLLAB_MCP_HOST_CAPABILITIES: "notify,claim,acknowledge,open_thread_url"
      })
    ).toEqual(["notify", "open_thread_url"]);
  });
});
