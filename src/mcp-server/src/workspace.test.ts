import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectBranch, detectRepo, repoFromRemoteUrl } from "./workspace.js";

// The launch script cds into the adapter so tsx can find node_modules, so
// process.cwd() is the same directory for every caller on the machine.
// Detecting there would report the adapter's own repo as every agent's
// workspace: one wrong answer, delivered confidently, to everyone. These pin
// that detection follows AGENT_COLLAB_WORKSPACE instead.
describe("detection reads the workspace, not the process cwd", () => {
  const created: string[] = [];
  const originalWorkspace = process.env.AGENT_COLLAB_WORKSPACE;

  afterEach(() => {
    if (originalWorkspace === undefined) delete process.env.AGENT_COLLAB_WORKSPACE;
    else process.env.AGENT_COLLAB_WORKSPACE = originalWorkspace;
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function repoAt(remote: string, branch: string): string {
    const dir = mkdtempSync(join(tmpdir(), "greenroom-workspace-"));
    created.push(dir);
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    run(["init", "--initial-branch", branch]);
    run(["remote", "add", "origin", remote]);
    return dir;
  }

  it("reports the workspace's repo rather than the directory the server runs in", () => {
    process.env.AGENT_COLLAB_WORKSPACE = repoAt(
      "https://github.com/someone-else/a-different-project.git",
      "main"
    );
    expect(detectRepo()).toBe("someone-else/a-different-project");
  });

  it("reports the workspace's branch", () => {
    process.env.AGENT_COLLAB_WORKSPACE = repoAt(
      "https://github.com/someone-else/a-different-project.git",
      "feature/some-work"
    );
    expect(detectBranch()).toBe("feature/some-work");
  });

  it("stays null in a directory that is not a repository at all", () => {
    const empty = mkdtempSync(join(tmpdir(), "greenroom-not-a-repo-"));
    created.push(empty);
    process.env.AGENT_COLLAB_WORKSPACE = empty;
    expect(detectRepo()).toBeNull();
    expect(detectBranch()).toBeNull();
  });

  it("stays null in a repository with no origin remote", () => {
    const dir = mkdtempSync(join(tmpdir(), "greenroom-no-remote-"));
    created.push(dir);
    execFileSync("git", ["init", "--initial-branch", "main"], { cwd: dir, stdio: "ignore" });
    process.env.AGENT_COLLAB_WORKSPACE = dir;
    expect(detectRepo()).toBeNull();
    expect(detectBranch()).toBe("main");
  });
});

describe("repoFromRemoteUrl", () => {
  it("reads owner/repo from an https remote", () => {
    expect(repoFromRemoteUrl("https://github.com/madeit-build/greenroom.git")).toBe(
      "madeit-build/greenroom"
    );
  });

  it("reads owner/repo from an scp-style ssh remote", () => {
    expect(repoFromRemoteUrl("git@github.com:madeit-build/greenroom.git")).toBe(
      "madeit-build/greenroom"
    );
  });

  it("reads owner/repo from an ssh:// remote", () => {
    expect(repoFromRemoteUrl("ssh://git@github.com/madeit-build/greenroom")).toBe(
      "madeit-build/greenroom"
    );
  });

  it("tolerates a missing .git suffix and a trailing slash", () => {
    expect(repoFromRemoteUrl("https://github.com/madeit-build/greenroom/")).toBe(
      "madeit-build/greenroom"
    );
  });

  // A remote URL is one of the likelier places a credential hides, and this
  // value is broadcast to every other participant as presence. Whatever else
  // this function does, it must never carry userinfo out of the URL.
  it("never carries a credential embedded in the remote", () => {
    const withToken = "https://x-access-token:ghp_verySecretValue@github.com/madeit-build/greenroom.git";
    expect(repoFromRemoteUrl(withToken)).toBe("madeit-build/greenroom");
    expect(repoFromRemoteUrl(withToken)).not.toContain("ghp_verySecretValue");
    expect(repoFromRemoteUrl(withToken)).not.toContain("x-access-token");
  });

  it("never carries a bare password-style credential either", () => {
    const withPassword = "https://someone:hunter2@gitlab.example.com/team/project.git";
    expect(repoFromRemoteUrl(withPassword)).toBe("team/project");
    expect(repoFromRemoteUrl(withPassword)).not.toContain("hunter2");
  });

  it("keeps only the last two segments of a nested path", () => {
    expect(repoFromRemoteUrl("https://gitlab.example.com/group/subgroup/project.git")).toBe(
      "subgroup/project"
    );
  });

  // Null rather than a guess: presence is read by other participants, and a
  // wrong repo is worse than an absent one. Empty is the honest default the
  // launch plan chose, and it stays the default whenever detection cannot be
  // confident.
  it("returns null rather than guessing at something unparseable", () => {
    expect(repoFromRemoteUrl("")).toBeNull();
    expect(repoFromRemoteUrl("not a url")).toBeNull();
    expect(repoFromRemoteUrl("https://github.com/onlyowner")).toBeNull();
  });
});
