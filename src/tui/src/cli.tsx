#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render } from "ink";
import { createDiagnostics, readHumanCredential } from "@greenroom/client";

import { App } from "./App.js";
import { loadTuiConfig } from "./config.js";
import { realDoctorDeps, runDoctor } from "./doctor.js";
import { realLoginDeps, runLogin } from "./login.js";
import { realRoomDeps } from "./room.js";

// A single async entry point with one top-level await at the bottom, rather
// than the brief's `process.exit(await runLogin(...))` scattered inline
// inside an `if`. Both compile and both exit correctly under this package's
// "type": "module" + module/moduleResolution: NodeNext tsconfig -- Node 24
// supports top-level await in ESM natively, and process.exit() terminates
// synchronously once the awaited value is in hand. Collecting the exit code
// into one variable, instead of calling process.exit() from three different
// branches, is what makes it easy to see this file cannot fall through and
// exit 0 by accident when a command is misspelled.
//
// Exported (and taking `argv` instead of reading `process.argv` directly) so
// a test can drive it without triggering the top-level `process.exit` below
// -- see the entry-point guard at the bottom of this file.
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...flags] = argv;
  const config = loadTuiConfig();

  if (command === "login") {
    return runLogin(realLoginDeps(config), { force: flags.includes("--force") });
  }

  if (command === "doctor") {
    const diagnostics = createDiagnostics(config.diagnosticsPath);
    return runDoctor(realDoctorDeps(config, diagnostics));
  }

  if (command && command !== "run") {
    console.error(`Unknown command: ${command}. Usage: greenroom [login [--force] | doctor]`);
    return 1;
  }

  const credential = readHumanCredential(config.identityFilePath, config.apiBaseUrl);
  if (!credential) {
    console.error("not logged in - run 'greenroom login'");
    return 1;
  }

  const diagnostics = createDiagnostics(config.diagnosticsPath);
  const deps = realRoomDeps(config, credential, diagnostics);
  // waitUntilExit(), not a bare render() call: render() returns as soon as
  // the first frame is painted, not when the user is done. `main()` here
  // feeds process.exit(await main()) below -- without awaiting exit, that
  // exit call would fire on the very next tick and tear the freshly
  // rendered UI down before anyone could see it, defeating the entire
  // point of an interactive app. Ctrl+C still terminates immediately via
  // Node's default SIGINT handling, since nothing here traps it (yet); this
  // path only covers a graceful exit once the app itself calls exit().
  await render(<App deps={deps} you={credential.handle} />).waitUntilExit();
  return 0;
}

// Runs `main()` and calls `process.exit()` only when this file is the actual
// process entry point (`node dist/cli.js ...` / `tsx src/cli.tsx ...` /
// the `greenroom` bin), not when a test imports it to call `main()` directly.
// Without this guard, importing this module for testing would immediately
// execute the whole CLI and terminate the test runner via `process.exit()`.
//
// `realpathSync(process.argv[1])`, not `process.argv[1]` verbatim: npm's own
// `bin` mechanism installs `greenroom` as a symlink (`node_modules/.bin/
// greenroom -> ../@greenroom/tui/dist/cli.js`, itself one more hop through
// the workspace symlink at `node_modules/@greenroom/tui`), and Node resolves
// symlinks when it turns the loaded module's path into `import.meta.url` but
// does NOT resolve them in `process.argv[1]`, which stays exactly the path
// invoked on the command line. Comparing the two directly, as this guard did
// before this fix, means they can never be equal for a symlinked entry point
// -- confirmed live: `node node_modules/.bin/greenroom doctor` (the exact
// invocation QUICKSTART.md documents) loaded this module, matched neither
// branch, and exited 0 having done nothing, no output, no error. `tsx
// src/cli.tsx` and `node dist/cli.js` (no symlink hop) never showed the bug,
// which is how it shipped past every earlier task's own verification.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const exitCode = await main();
  process.exit(exitCode);
}
