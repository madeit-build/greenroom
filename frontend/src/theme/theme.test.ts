import { describe, expect, test } from "vitest";
import { theme } from "./theme";

describe("Made I.T. theme", () => {
  test("uses zero radius as the brand signature", () => {
    expect(theme.defaultRadius).toBe(0);
  });
  test("primary color is the monochrome ink scale, no accent hue", () => {
    expect(theme.primaryColor).toBe("ink");
    expect(theme.colors?.ink).toHaveLength(10);
  });
  test("uses Inter for sans and IBM Plex Mono for mono", () => {
    expect(theme.fontFamily).toContain("Inter");
    expect(theme.fontFamilyMonospace).toContain("IBM Plex Mono");
  });
});
