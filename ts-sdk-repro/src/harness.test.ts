import { beforeEach, describe, expect, it } from "vitest";
import {
  harnessName,
  resetHarnessForTests,
  setHarnessName,
  whenHarnessKnown
} from "./harness.js";

describe("the harness name", () => {
  beforeEach(() => resetHarnessForTests());

  it("reads as unknown before the handshake lands", () => {
    expect(harnessName()).toBe("unknown");
  });

  it("resolves the waiter as soon as the handshake lands", async () => {
    const waiting = whenHarnessKnown(5000);
    setHarnessName("claude-code");
    await expect(waiting).resolves.toBe("claude-code");
  });

  it("resolves immediately when the handshake already landed", async () => {
    setHarnessName("codex");
    await expect(whenHarnessKnown(5000)).resolves.toBe("codex");
  });

  it("falls back to unknown rather than hanging when no handshake arrives", async () => {
    // A client that never sends notifications/initialized must not keep the
    // server from starting its heartbeat.
    await expect(whenHarnessKnown(1)).resolves.toBe("unknown");
  });

  it("treats a blank client name as unknown", () => {
    setHarnessName("   ");
    expect(harnessName()).toBe("unknown");
  });

  it("does not reject a late handshake after the timeout already fired", async () => {
    await expect(whenHarnessKnown(1)).resolves.toBe("unknown");
    expect(() => setHarnessName("claude-code")).not.toThrow();
    expect(harnessName()).toBe("claude-code");
  });
});
