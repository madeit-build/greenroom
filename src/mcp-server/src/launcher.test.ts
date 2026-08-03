import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "run.sh");

type TsxLocation = "workspace root" | "package" | "nowhere";

/**
 * Builds a throwaway tree shaped like a checkout, with a stub tsx that reports
 * the arguments it was handed. Where the stub lands is the whole point: npm
 * workspaces hoist bin shims to the root, a standalone install leaves them in
 * the package.
 */
function checkout(tsxAt: TsxLocation): string {
  const root = mkdtempSync(join(tmpdir(), "greenroom-launcher-"));
  const pkg = join(root, "src", "mcp-server");
  mkdirSync(join(pkg, "scripts"), { recursive: true });
  mkdirSync(join(pkg, "src"), { recursive: true });
  mkdirSync(join(pkg, "node_modules", ".bin"), { recursive: true });
  copyFileSync(launcher, join(pkg, "scripts", "run.sh"));
  chmodSync(join(pkg, "scripts", "run.sh"), 0o755);
  writeFileSync(join(pkg, "src", "server.ts"), "");

  if (tsxAt !== "nowhere") {
    const bin = tsxAt === "workspace root" ? join(root, "node_modules", ".bin") : join(pkg, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const stub = join(bin, "tsx");
    writeFileSync(stub, '#!/usr/bin/env bash\necho "tsx ran: $1"\n');
    chmodSync(stub, 0o755);
  }

  return root;
}

function launch(root: string) {
  return spawnSync("bash", [join(root, "src", "mcp-server", "scripts", "run.sh")], {
    encoding: "utf8",
    input: ""
  });
}

describe("the mcp server launcher", () => {
  it("finds tsx when npm workspaces hoisted it to the checkout root", () => {
    const result = launch(checkout("workspace root"));
    expect(result.stdout).toContain("tsx ran: src/server.ts");
    expect(result.status).toBe(0);
  });

  it("finds tsx when a standalone install left it in the package", () => {
    const result = launch(checkout("package"));
    expect(result.stdout).toContain("tsx ran: src/server.ts");
    expect(result.status).toBe(0);
  });

  it("names the missing dependency and the fix when tsx is nowhere", () => {
    const result = launch(checkout("nowhere"));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("tsx not found");
    expect(result.stderr).toContain("npm install");
  });
});
