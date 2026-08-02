import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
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

  return {
    log(kind, detail) {
      if (disabled || !path) return;
      const event: DiagnosticEvent = {
        at: new Date().toISOString(),
        kind,
        ...(detail ? { detail: redact(detail) as Record<string, unknown> } : {}),
      };
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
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
