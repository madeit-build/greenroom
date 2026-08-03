import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The authorship rule exists twice because src/frontend sits outside the root
// npm workspaces and cannot import @greenroom/client. Matching the two by
// convention would leave enforcement to whoever remembers; this makes a
// divergence a red CI job instead of a review question.
//
// It guards the RULE and not the two renderers, which necessarily differ.
// Presentation can still drift between surfaces and only review catches that.

const here = dirname(fileURLToPath(import.meta.url));

// Comments differ on purpose: the web copy carries an extra note saying it is a
// duplicate. Only the executable code has to match.
function code(path: string): string {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"))
    .join("\n");
}

describe("the duplicated authorship rule", () => {
  const web = resolve(here, "authorship.ts");
  const tui = resolve(here, "../../../tui/src/authorship.ts");

  it("has not drifted from the TUI copy", () => {
    expect(code(web)).toBe(code(tui));
  });

  // Without this, a `code()` that silently returned "" for both files would
  // make the comparison above pass against nothing at all.
  it("is actually reading both files", () => {
    expect(code(web)).toContain("export function authorshipNote");
    expect(code(tui)).toContain("export function authorshipNote");
  });
});
