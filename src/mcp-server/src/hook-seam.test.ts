import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Not a behaviour test. This pins the architectural constraint that makes a
// future SessionStart hook a thin CLI entry point instead of a refactor: the
// brief must be computable from the file and the API alone, in a process where
// no MCP server exists.
describe("the identity brief seam", () => {
  it("imports nothing from the mcp sdk or the server", () => {
    const source = readFileSync(new URL("./identity-brief.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/modelcontextprotocol/);
      expect(specifier).not.toMatch(/\.\/server\.js/);
      expect(specifier).not.toMatch(/\.\/identity\.js/);
      expect(specifier).not.toMatch(/\.\/config\.js/);
    }
  });
});
