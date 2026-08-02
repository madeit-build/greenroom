#!/usr/bin/env node
import { createDiagnostics } from "@greenroom/client";

import { loadTuiConfig } from "./config.js";
import { realDoctorDeps, runDoctor } from "./doctor.js";
import { realLoginDeps, runLogin } from "./login.js";

// A single async entry point with one top-level await at the bottom, rather
// than the brief's `process.exit(await runLogin(...))` scattered inline
// inside an `if`. Both compile and both exit correctly under this package's
// "type": "module" + module/moduleResolution: NodeNext tsconfig -- Node 24
// supports top-level await in ESM natively, and process.exit() terminates
// synchronously once the awaited value is in hand. Collecting the exit code
// into one variable, instead of calling process.exit() from three different
// branches, is what makes it easy to see this file cannot fall through and
// exit 0 by accident when a command is misspelled.
async function main(): Promise<number> {
  const [command, ...flags] = process.argv.slice(2);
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

  console.error("The room is not built yet. `greenroom login` and `greenroom doctor` work.");
  return 1;
}

const exitCode = await main();
process.exit(exitCode);
