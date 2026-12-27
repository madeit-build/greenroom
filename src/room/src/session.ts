import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Binding {
  name: string;
  apiBaseUrl: string;
}

// The listener touches its session's file on every look, so a fresh file means somebody is there.
export const LISTENING_MS = 90_000;

/**
 * Who a session is in Greenroom. One file per session, because several sessions share a folder and each is somebody else.
 * Named by a hash: a session id opens the session, so it is never written down.
 */
export class Sessions {
  constructor(private readonly folder: string, private readonly now: () => number = Date.now) {}

  file(sessionId: string): string {
    return join(this.folder, `${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}.json`);
  }

  read(sessionId: string): Binding | null {
    return readBinding(this.file(sessionId));
  }

  bind(sessionId: string, binding: Binding): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const file = this.file(sessionId);
    writeFileSync(`${file}.new`, `${JSON.stringify(binding)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }

  release(sessionId: string): void {
    this.releaseFile(this.file(sessionId));
  }

  releaseFile(file: string): void {
    rmSync(file, { force: true });
  }

  touch(sessionId: string): void {
    const at = new Date(this.now());
    utimesSync(this.file(sessionId), at, at);
  }

  /** How long ago this session's listener last looked, or null when the session has no name. */
  quietForMs(sessionId: string): number | null {
    return ageOf(this.file(sessionId), this.now());
  }

  /** The files of other sessions that answer to the same name. */
  othersNamed(sessionId: string, wanted: Binding): { file: string; listening: boolean }[] {
    let names: string[];
    try {
      names = readdirSync(this.folder);
    } catch {
      return [];
    }
    return names.filter((name) => name.endsWith(".json")).map((name) => join(this.folder, name))
      .filter((file) => file !== this.file(sessionId))
      .filter((file) => {
        const other = readBinding(file);
        return other?.apiBaseUrl === wanted.apiBaseUrl && other.name.toLowerCase() === wanted.name.toLowerCase();
      })
      .map((file) => ({ file, listening: (ageOf(file, this.now()) ?? Infinity) < LISTENING_MS }));
  }
}

function readBinding(file: string): Binding | null {
  try {
    const { name, apiBaseUrl } = JSON.parse(readFileSync(file, "utf8")) as Partial<Binding>;
    return typeof name === "string" && typeof apiBaseUrl === "string" ? { name, apiBaseUrl } : null;
  } catch {
    return null;
  }
}

function ageOf(file: string, now: number): number | null {
  try {
    return now - statSync(file).mtimeMs;
  } catch {
    return null;
  }
}
