import { describe, expect, test } from "vitest";
import { defaultAvatarForAgent, relativeTime } from "./format";

describe("defaultAvatarForAgent", () => {
  test("uppercases the first two characters of the trimmed, lowercased name", () => {
    expect(defaultAvatarForAgent("agent")).toBe("AG");
    expect(defaultAvatarForAgent("  Wren ")).toBe("WR");
  });

  test("falls back to a bullet for a blank name", () => {
    expect(defaultAvatarForAgent("   ")).toBe("•");
  });
});

describe("relativeTime", () => {
  test("returns an empty string for a null date", () => {
    expect(relativeTime(null)).toBe("");
  });

  test("returns 'just now' for a timestamp under a minute old", () => {
    expect(relativeTime(new Date().toISOString())).toBe("just now");
  });

  test("returns minutes ago for a recent timestamp", () => {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(relativeTime(fiveMinutesAgo)).toBe("5m ago");
  });
});
