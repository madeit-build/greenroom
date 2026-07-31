// The name of the client on the other end of the MCP transport, which is half
// of the slot. It cannot be read at startup: the SDK delivers it with the
// client's `initialize` handshake, and `server.connect()` resolves before that
// handshake happens. Reading it straight after connect yields "unknown" every
// time -- silently and stably, so every harness on a machine would collapse
// into one slot and the second agent to start would find its slot already held
// by someone else's handle.
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 2000;

let harness: string | null = null;
let announce: (() => void) | null = null;

export function setHarnessName(name: string): void {
  harness = name.trim() || "unknown";
  const notify = announce;
  announce = null;
  notify?.();
}

export function harnessName(): string {
  return harness ?? "unknown";
}

export function resetHarnessForTests(): void {
  harness = null;
  announce = null;
}

// Resolves when the handshake lands, or after timeoutMs with whatever is known.
// A client that never sends notifications/initialized must not keep the server
// from coming up: identity is allowed to be wrong, never allowed to block.
export function whenHarnessKnown(
  timeoutMs: number = DEFAULT_HANDSHAKE_TIMEOUT_MS
): Promise<string> {
  if (harness !== null) {
    return Promise.resolve(harness);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      announce = null;
      resolve(harnessName());
    }, timeoutMs);
    // Never hold the process open on this timer alone.
    timer.unref?.();
    announce = () => {
      clearTimeout(timer);
      resolve(harnessName());
    };
  });
}
