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
  // Must await waitUntilExit(), not just call render(), since process.exit()
  // below would otherwise fire on the next tick and tear the UI down the
  // moment it starts.
  await render(<App deps={deps} you={credential.handle} />).waitUntilExit();
  return 0;
}

// Compares realpathSync(process.argv[1]) against the resolved module path, not
// the raw argv value, because npm's bin shim installs `greenroom` as a symlink
// and Node resolves symlinks for import.meta.url but not for process.argv[1].
// A direct comparison of the two never matches for the symlinked entry point,
// which shipped broken and silently exited 0 with no output.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const exitCode = await main();
  process.exit(exitCode);
}
