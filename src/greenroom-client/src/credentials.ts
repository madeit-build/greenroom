import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface HumanCredential {
  handle: string;
  secret: string;
}

interface ServerEntry {
  slots?: Record<string, string>;
  roster?: unknown[];
  credentials?: Record<string, string>;
  // The human's credential. Deliberately not folded into `credentials`,
  // which is keyed by agent handle: a TUI posting as an agent would make
  // the roster misreport who is in the room and leave thread history
  // unattributable after the fact. Keeping the two apart is structural,
  // not conventional.
  human?: HumanCredential;
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

// Throws on anything other than "the file does not exist yet." A missing
// file is safe to treat as empty -- there is nothing to lose -- but a file
// that exists and cannot be read or parsed might still hold another
// server's agent slots and credentials. Callers that only need to answer a
// query (readHumanCredential) can degrade that throw to "no credential";
// the write path below depends on it staying a throw so it never overwrites
// data it could not first inspect.
function readAll(path: string): Record<string, ServerEntry> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
  const parsed = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null ? parsed : {};
}

export function readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null {
  let entry: ServerEntry | undefined;
  try {
    entry = readAll(path)[apiBaseUrl];
  } catch {
    // The file is a cache; the server is authoritative. Reading is
    // non-destructive, so every failure here degrades to "no credential"
    // rather than a crash.
    return null;
  }
  const human = entry?.human;
  if (!human || typeof human.handle !== "string" || typeof human.secret !== "string") {
    return null;
  }
  return { handle: human.handle, secret: human.secret };
}

export function writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void {
  let all: Record<string, ServerEntry>;
  try {
    all = readAll(path);
  } catch (error) {
    // The file exists but could not be read or parsed. Writing anyway would
    // replace its entire contents with just this one entry, silently
    // destroying every other server's agent slots and credentials. Refuse
    // instead: losing this write is recoverable (log in again); losing an
    // agent's stored credential silently is not.
    console.error(`agent-collab: could not read identity file at ${path}; not writing to avoid data loss: ${error}`);
    return;
  }

  all[apiBaseUrl] = { ...(all[apiBaseUrl] ?? {}), human: credential };

  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    console.error(`agent-collab: could not persist human credential to ${path}: ${error}`);
    return;
  }

  try {
    // Load-bearing: the mode option on writeFileSync only applies at file
    // creation, so a file that already existed at a looser mode would keep
    // it without this active tighten.
    chmodSync(path, 0o600);
  } catch (error) {
    console.error(`agent-collab: could not tighten permissions on ${path}: ${error}`);
  }
}
