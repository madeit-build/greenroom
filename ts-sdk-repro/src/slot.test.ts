import { afterEach, describe, expect, it } from "vitest";
import { deriveSlot, workspacePath } from "./slot.js";

describe("deriveSlot", () => {
  it("is stable for the same workspace and harness", () => {
    expect(deriveSlot("/code/agent-collab", "claude-code")).toBe(
      deriveSlot("/code/agent-collab", "claude-code")
    );
  });

  it("separates harnesses in one workspace", () => {
    expect(deriveSlot("/code/agent-collab", "claude-code")).not.toBe(
      deriveSlot("/code/agent-collab", "codex")
    );
  });

  it("separates workspaces for one harness", () => {
    expect(deriveSlot("/code/a", "claude-code")).not.toBe(deriveSlot("/code/b", "claude-code"));
  });

  it("ignores a trailing slash and case on the path", () => {
    expect(deriveSlot("/code/agent-collab/", "claude-code")).toBe(
      deriveSlot("/Code/Agent-Collab", "claude-code")
    );
  });

  it("returns 32 hex characters", () => {
    expect(deriveSlot("/code/x", "codex")).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("workspacePath", () => {
  const ORIGINAL = process.env.AGENT_COLLAB_WORKSPACE;
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.AGENT_COLLAB_WORKSPACE;
    else process.env.AGENT_COLLAB_WORKSPACE = ORIGINAL;
  });

  it("prefers the workspace the launcher captured", () => {
    // run.sh has to cd into the adapter to find node_modules, so cwd is a
    // constant by the time the server runs. Without this, every workspace on
    // the machine collapses into one slot per harness.
    process.env.AGENT_COLLAB_WORKSPACE = "/code/somewhere-else";
    expect(workspacePath()).toBe("/code/somewhere-else");
  });

  it("falls back to cwd when the launcher did not set it", () => {
    delete process.env.AGENT_COLLAB_WORKSPACE;
    expect(workspacePath()).toBe(process.cwd());
  });

  it("ignores a blank value rather than slotting on an empty path", () => {
    process.env.AGENT_COLLAB_WORKSPACE = "   ";
    expect(workspacePath()).toBe(process.cwd());
  });

  it("gives two workspaces different slots under one harness", () => {
    process.env.AGENT_COLLAB_WORKSPACE = "/code/a";
    const a = deriveSlot(workspacePath(), "claude-code");
    process.env.AGENT_COLLAB_WORKSPACE = "/code/b";
    expect(deriveSlot(workspacePath(), "claude-code")).not.toBe(a);
  });
});
