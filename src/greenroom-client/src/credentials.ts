import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface HumanCredential {
  handle: string;
  secret: string;
}

export class CredentialStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialStoreError";
  }
}

interface ServerEntry {
  slots?: Record<string, string>;
  roster?: unknown[];
  credentials?: Record<string, string>;
  // Deliberately not folded into `credentials`, which is keyed by agent
  // handle: a TUI posting as an agent would make the roster misreport who is
  // in the room and leave thread history unattributable.
  human?: HumanCredential;
}

export function defaultIdentityFilePath(): string {
  return join(homedir(), ".agent-collab", "identities.json");
}

// Reads degrade to empty; writes throw. A write that treated an unreadable
// file as empty would silently destroy another component's stored agent
// slots and credentials, so any read failure other than ENOENT (file not
// yet created) throws CredentialStoreError instead of risking an overwrite.
function readAll(path: string): Record<string, ServerEntry> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw new CredentialStoreError(`could not read identity file at ${path}: ${(error as Error).message}`);
  }
  const parsed = JSON.parse(raw);
  // Array.isArray is required because typeof [] === "object", so a
  // top-level JSON array would otherwise slip past this guard. JSON.stringify
  // silently drops a string key assigned onto an array, so the credential
  // would vanish with nothing thrown and nothing logged.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CredentialStoreError(`identity file at ${path} does not contain a JSON object`);
  }
  return parsed;
}

export function readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null {
  let entry: ServerEntry | undefined;
  try {
    entry = readAll(path)[apiBaseUrl];
  } catch {
    // The file is a cache; the server is authoritative, so a read failure
    // degrades to "no credential" rather than a crash.
    return null;
  }
  const human = entry?.human;
  if (!human || typeof human.handle !== "string" || typeof human.secret !== "string") {
    return null;
  }
  return { handle: human.handle, secret: human.secret };
}

// The thrown error carries the path, never the handle or secret; the caller
// decides what the human sees.
export function writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void {
  const all = readAll(path);
  all[apiBaseUrl] = { ...(all[apiBaseUrl] ?? {}), human: credential };

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });

  // writeFileSync's mode option only applies at file creation, so a file
  // that already existed at a looser mode needs this active tighten.
  chmodSync(path, 0o600);
}

export interface AgentIdentity {
  handle: string;
  name: string;
  secret: string;
}

interface RosterRow {
  handle: string;
  name: string;
}

const agentSlot = (name: string): string => `peer:${name}`;
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * An agent this machine already holds a credential for, by name. Unlike the
 * human read above this throws on an unreadable file: "nobody here has that
 * name" would send the caller off to mint a second identity.
 */
export function findAgentIdentity(path: string, apiBaseUrl: string, name: string): AgentIdentity | null {
  const entry = readAll(path)[apiBaseUrl];
  const roster = (entry?.roster ?? []) as RosterRow[];
  const slot = Object.keys(entry?.slots ?? {}).find((key) => sameName(key, agentSlot(name)));
  const handle = slot ? entry?.slots?.[slot] : roster.find((row) => sameName(row.name, name))?.handle;
  const secret = handle ? entry?.credentials?.[handle] : undefined;
  if (!handle || !secret) return null;
  return { handle, secret, name: roster.find((row) => row.handle === handle)?.name ?? name };
}

/** Adds or replaces one agent and leaves every other entry in the file alone. */
export function writeAgentIdentity(path: string, apiBaseUrl: string, identity: AgentIdentity): void {
  const all = readAll(path);
  const entry = all[apiBaseUrl] ?? {};
  const others = ((entry.roster ?? []) as RosterRow[]).filter((row) => row.handle !== identity.handle);
  all[apiBaseUrl] = {
    ...entry,
    slots: { ...(entry.slots ?? {}), [agentSlot(identity.name)]: identity.handle },
    roster: [...others, { handle: identity.handle, name: identity.name, avatar: null, lastSeenSlot: null }],
    credentials: { ...(entry.credentials ?? {}), [identity.handle]: identity.secret },
  };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Renamed into place, because every agent on the machine reads this file while it is written.
  const next = `${path}.${process.pid}.new`;
  writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, path);
}

/** The servers this machine holds any identity for. */
export function knownServers(path: string): string[] {
  return Object.keys(readAll(path));
}
