import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createDiagnostics, defaultIdentityFilePath } from "@greenroom/client";
import { run } from "./room.js";

const folder = join(homedir(), ".agent-collab");

async function piped(): Promise<string | null> {
  if (process.stdin.isTTY) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const code = await run(process.argv.slice(2), {
  env: process.env,
  identityFile: process.env.AGENT_COLLAB_IDENTITY_FILE?.trim() || defaultIdentityFilePath(),
  sessionsFolder: process.env.GREENROOM_SESSIONS_FOLDER?.trim() || join(folder, "sessions"),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  input: piped,
  now: Date.now,
  sleep: (ms) => sleep(ms, undefined, { ref: true }),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  diagnostics: createDiagnostics(process.env.GREENROOM_LOG?.trim() || join(folder, "room.jsonl")),
});
// Once what was printed is out: exiting at once cuts a pipe off after 64 KB. Exiting at all, because a timer may still run.
process.stdout.write("", () => process.exit(code));
