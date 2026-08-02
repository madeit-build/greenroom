import {
  ApiError, connectSocket, getHealth, getSessionConfig, listThreads, readHumanCredential,
  type Diagnostics, type HumanCredential, type SocketOptions,
} from "@greenroom/client";

export type SocketCheckResult =
  | { outcome: "connected" }
  | { outcome: "refused"; statusCode: number }
  | { outcome: "unreachable"; message: string }
  | { outcome: "timeout" };

export interface DoctorDeps {
  apiBaseUrl: string;
  websocketUrl: string;
  identityFilePath: string;
  write(line: string): void;
  readCredential(path: string, apiBaseUrl: string): HumanCredential | null;
  checkHealth(apiBaseUrl: string): Promise<void>;
  checkSessionConfig(apiBaseUrl: string): Promise<{ anon_read: boolean }>;
  checkThreads(options: { apiBaseUrl: string; handle: string; token: string }): Promise<void>;
  checkSocket(options: { websocketUrl: string; handle: string; token: string }): Promise<SocketCheckResult>;
  diagnostics: Diagnostics;
}

// Every check runs, regardless of earlier failures, and the summary line
// reports 1 if any of them failed. A "stop at the first failure" doctor would
// make a human fix, rerun, hit the next failure, fix, rerun again -- for a
// command whose entire purpose is showing what is broken in one pass. The
// two checks that need a credential (4 and 5) are the only ones that skip
// rather than run, since without one they would just re-report check 1's
// finding under a different name.
export async function runDoctor(deps: DoctorDeps): Promise<number> {
  let healthy = true;

  const credential = deps.readCredential(deps.identityFilePath, deps.apiBaseUrl);
  if (credential) {
    deps.write(`pass: logged in as ${credential.handle}`);
  } else {
    deps.write("fail: not logged in - run 'greenroom login'");
    healthy = false;
  }

  try {
    await deps.checkHealth(deps.apiBaseUrl);
    deps.write(`pass: reached ${deps.apiBaseUrl}`);
  } catch {
    deps.write(`fail: cannot reach ${deps.apiBaseUrl} - is the server up?`);
    healthy = false;
  }

  try {
    const sessionConfig = await deps.checkSessionConfig(deps.apiBaseUrl);
    deps.write(`pass: anon_read is ${sessionConfig.anon_read}`);
  } catch {
    deps.write(`fail: could not read ${deps.apiBaseUrl}/session/config`);
    healthy = false;
  }

  let threadsAccepted = false;
  if (!credential) {
    deps.write("skip: /threads - no credential to authenticate with (see check 1)");
  } else {
    try {
      await deps.checkThreads({ apiBaseUrl: deps.apiBaseUrl, handle: credential.handle, token: credential.secret });
      deps.write("pass: /threads accepted the stored credential");
      threadsAccepted = true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        deps.write("fail: credential rejected - run 'greenroom login --force'");
      } else {
        deps.write(`fail: could not reach ${deps.apiBaseUrl}/threads`);
      }
      healthy = false;
    }
  }

  if (!credential) {
    deps.write("skip: websocket handshake - no credential to authenticate with (see check 1)");
  } else {
    const result = await deps.checkSocket({
      websocketUrl: deps.websocketUrl, handle: credential.handle, token: credential.secret,
    });
    if (result.outcome === "connected") {
      deps.write("pass: websocket handshake completed");
    } else if (result.outcome === "refused") {
      // The interesting case Task 4 exists to distinguish: a 403 here while
      // /threads just accepted the same credential over REST means the two
      // auth paths disagree, not that the credential is bad.
      if (result.statusCode === 403 && threadsAccepted) {
        deps.write(
          "fail: websocket handshake refused with 403, but /threads just accepted the same credential over REST "
            + "- the two auth paths disagree, this is not a simple bad-credential case"
        );
      } else {
        deps.write(`fail: websocket handshake refused with ${result.statusCode}`);
      }
      healthy = false;
    } else if (result.outcome === "timeout") {
      deps.write(`fail: websocket handshake at ${deps.websocketUrl} timed out`);
      healthy = false;
    } else {
      deps.write(`fail: could not reach ${deps.websocketUrl} - ${result.message}`);
      healthy = false;
    }
  }

  const recent = deps.diagnostics.tail(10);
  deps.write(`last ${recent.length} diagnostic event(s):`);
  for (const event of recent) {
    deps.write(`  ${event.at} ${event.kind}${event.detail ? ` ${JSON.stringify(event.detail)}` : ""}`);
  }

  return healthy ? 0 : 1;
}

// One-shot handshake check: connects, waits for the first terminal status
// (connected, an auth refusal, or a plain disconnect), then closes -- never
// leaving connectSocket's own reconnect-with-backoff loop running past this
// function's return. A timeout guards against a handshake that never
// resolves either way, so `greenroom doctor` cannot hang the terminal.
export function checkSocketHandshake(
  options: { websocketUrl: string; handle: string; token: string },
  diagnostics: Diagnostics,
  timeoutMs = 5000,
  createSocket?: SocketOptions["createSocket"]
): Promise<SocketCheckResult> {
  return new Promise((resolve) => {
    let settled = false;
    let socketHandle: { close(): void } | null = null;

    const timer = setTimeout(() => finish({ outcome: "timeout" }), timeoutMs);

    function finish(result: SocketCheckResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socketHandle?.close();
      resolve(result);
    }

    socketHandle = connectSocket(
      {
        websocketUrl: options.websocketUrl,
        handle: options.handle,
        token: options.token,
        diagnostics,
        createSocket,
      },
      {
        onEvent: () => {},
        onStatus: (status, detail) => {
          if (status === "connected") {
            finish({ outcome: "connected" });
          } else if (status === "unauthorized") {
            const match = /(\d+)/.exec(detail ?? "");
            finish({ outcome: "refused", statusCode: match ? Number(match[1]) : 0 });
          } else if (status === "disconnected") {
            const lastError = diagnostics.tail(5).reverse().find((event) => event.kind === "socket.error");
            const message = typeof lastError?.detail?.message === "string"
              ? lastError.detail.message
              : "connection failed";
            finish({ outcome: "unreachable", message });
          }
        },
      }
    );
  });
}

export function realDoctorDeps(
  config: { apiBaseUrl: string; websocketUrl: string; identityFilePath: string },
  diagnostics: Diagnostics
): DoctorDeps {
  return {
    ...config,
    write: (line) => console.log(line),
    readCredential: readHumanCredential,
    // Checks 2-4 all now go through @greenroom/client's api.ts (getHealth,
    // getSessionConfig, listThreads) instead of a raw `fetch` doctor.ts used
    // to call directly -- doctor was the one place in the TUI that spoke
    // HTTP itself rather than through the client package, and the raw calls
    // meant these three checks wrote nothing to the diagnostics log on
    // failure (see api.ts's own `api.error` logging, which only a `request()`
    // call produces). All three now log the same way check 5's websocket
    // handshake already did, so the "last 10 events" tail at the bottom of a
    // doctor run can actually explain a REST failure, not just a socket one.
    checkHealth: (apiBaseUrl) => getHealth(apiBaseUrl, diagnostics),
    checkSessionConfig: (apiBaseUrl) => getSessionConfig(apiBaseUrl, diagnostics),
    checkThreads: async (options) => {
      await listThreads({ ...options, diagnostics });
    },
    checkSocket: (options) => checkSocketHandshake(options, diagnostics),
    diagnostics,
  };
}
