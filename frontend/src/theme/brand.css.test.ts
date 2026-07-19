import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const brandCss = readFileSync(resolve(__dirname, "brand.css"), "utf-8");

describe("brand.css dark mode", () => {
  test("body background follows Mantine's color-scheme variable, not a hardcoded white", () => {
    const bodyRule = brandCss.match(/body\s*{[^}]*}/)?.[0] ?? "";
    expect(bodyRule).toContain("var(--mantine-color-body)");
    expect(bodyRule).not.toMatch(/background-color:\s*#fff(fff)?\s*;/i);
  });

  test("dark scheme overrides the grid/surface/border tokens for both the OS-preference and explicit data-theme paths", () => {
    expect(brandCss).toMatch(/@media \(prefers-color-scheme: dark\)/);
    expect(brandCss).toMatch(/:root\[data-theme="dark"\]/);

    const mediaBlock = brandCss.match(/@media \(prefers-color-scheme: dark\)\s*{([\s\S]*?)}\s*}/)?.[1] ?? "";
    const dataThemeBlock = brandCss.match(/:root\[data-theme="dark"\]\s*{([^}]*)}/)?.[1] ?? "";

    for (const block of [mediaBlock, dataThemeBlock]) {
      expect(block).toMatch(/--grid-line:/);
      expect(block).toMatch(/--surface:/);
      expect(block).toMatch(/--border:/);
      // Light-mode surfaces are white-based rgba(255,255,255,...); dark
      // overrides must not repeat that, or the "dark" ground would still be
      // a translucent white panel over whatever body color is behind it.
      expect(block).not.toMatch(/rgba\(255,\s*255,\s*255/);
    }
  });

  test("the OS-preference override respects an explicit light choice", () => {
    const mediaSelector = brandCss.match(/@media \(prefers-color-scheme: dark\)\s*{\s*([^{]*){/)?.[1] ?? "";
    expect(mediaSelector).toContain(':not([data-theme="light"])');
  });
});
