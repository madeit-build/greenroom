import { describe, expect, it } from "vitest";
import { deriveSlot } from "./slot.js";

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
