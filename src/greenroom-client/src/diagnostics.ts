import { appendFileSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface DiagnosticEvent {
  at: string;
  kind: string;
  detail?: Record<string, unknown>;
}

export interface Diagnostics {
  log(kind: string, detail?: Record<string, unknown>): void;
  tail(count: number): DiagnosticEvent[];
}

const SECRET_PATTERN = /grt_[A-Za-z0-9_-]+/g;
const SECRET_KEYS = new Set(["token", "secret", "credential", "authorization", "x-identity-token"]);

// Redaction happens at the sink, not at every call site. A caller that has to
// remember to strip its own secrets will eventually forget.
export function redact(value: unknown): unknown {
  if (typeof value === "string") return value.replace(SECRET_PATTERN, "grt_***");
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) =>
        SECRET_KEYS.has(key.toLowerCase()) ? [key, "grt_***"] : [key, redact(entry)]
      )
    );
  }
  return value;
}

export function createDiagnostics(path: string | null): Diagnostics {
  let disabled = path === null;
  let modeEnsured = false;

  return {
    log(kind, detail) {
      if (disabled || !path) return;
      // Building `event` (in particular, redact(detail)) has to live inside
      // this same try: redact() recurses through `detail` with no cycle
      // detection, so a circular structure blows the call stack there, not
      // in the fs calls below. Constructing it outside the try would let
      // that throw straight out of log(), breaking the one guarantee this
      // whole file exists to make -- diagnostics must never be the reason
      // something fails.
      try {
        const event: DiagnosticEvent = {
          at: new Date().toISOString(),
          // `kind` is caller-supplied free text and gets the same treatment as
          // `detail`. A sink that redacts only some of its arguments is not a
          // sink, it is a suggestion.
          kind: redact(kind) as string,
          ...(detail ? { detail: redact(detail) as Record<string, unknown> } : {}),
        };
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
        if (!modeEnsured) {
          // appendFileSync's mode applies only at creation, so a log file that
          // already existed keeps its old mode. Once per process is enough.
          chmodSync(path, 0o600);
          modeEnsured = true;
        }
      } catch {
        // Diagnostics must never be the reason something fails. One failure
        // disables the sink so a broken path does not cost a syscall per event.
        disabled = true;
      }
    },

    tail(count) {
      if (!path) return [];
      try {
        return readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => { try { return JSON.parse(line) as DiagnosticEvent; } catch { return null; } })
          .filter((event): event is DiagnosticEvent => event !== null)
          .slice(-count);
      } catch {
        return [];
      }
    },
  };
}
