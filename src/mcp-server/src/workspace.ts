// Derives the workspace a session is sitting in, so presence can say where an
// agent is working without an operator having to set two env vars per slot.
// The env vars stay authoritative when set; this only fills the gap they leave.
//
// Everything here fails to null rather than guessing. This value is broadcast
// to every other participant, and a confidently wrong repo is worse than an
// absent one -- "empty is the honest default" was a deliberate choice, and it
// stays the default whenever detection cannot be sure.
import { execFileSync } from "node:child_process";
import { workspacePath } from "./slot.js";

// A git remote is one of the likelier places a credential hides
// (https://x-access-token:ghp_...@github.com/owner/repo). Only the last two
// path segments ever leave this function, so no userinfo, host, port or query
// can ride along into a presence record.
const PATH_SEGMENT = /[^/:]+/g;

export function repoFromRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // Drop any scheme and userinfo before looking at path segments at all, so a
  // credential cannot be mistaken for one. Handles both `scheme://user:pw@host`
  // and scp-style `user@host:path`.
  const withoutScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const withoutUserinfo = withoutScheme.replace(/^[^/]*@/, "");

  const path = withoutUserinfo.replace(/\.git\/?$/, "").replace(/\/+$/, "");
  const segments = path.match(PATH_SEGMENT) ?? [];
  // First segment is the host; owner/repo needs two more beyond it.
  if (segments.length < 3) return null;

  const repo = segments[segments.length - 1];
  const owner = segments[segments.length - 2];
  if (!owner || !repo) return null;
  return `${owner}/${repo}`;
}

// Runs in the WORKSPACE, never in process.cwd(). The launch script cds into the
// adapter so tsx can find its node_modules, so by the time this runs cwd is the
// adapter directory -- the same path for every caller on the machine. Detecting
// there would report the adapter's own repo and branch as every agent's
// workspace, which is exactly the confidently-wrong answer this module exists
// to avoid. workspacePath() is the same source the slot uses.
//
// Bounded and quiet: a missing git, a directory that is not a repo, or a
// pathological hang must never delay or break server startup. stdio is
// swallowed because Ink and the MCP stdio transport both own their streams.
function git(args: string[]): string | null {
  try {
    const output = execFileSync("git", args, {
      cwd: workspacePath(),
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const trimmed = output.trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

export function detectRepo(): string | null {
  const remote = git(["remote", "get-url", "origin"]);
  return remote ? repoFromRemoteUrl(remote) : null;
}

// `branch --show-current` rather than `rev-parse --abbrev-ref HEAD`: it answers
// correctly in a repository with no commits yet, where rev-parse fails outright
// on the unborn HEAD, and it returns empty on a detached HEAD rather than the
// literal string "HEAD". Empty becomes null here, which is the honest answer -
// a detached HEAD names no branch.
export function detectBranch(): string | null {
  return git(["branch", "--show-current"]);
}
