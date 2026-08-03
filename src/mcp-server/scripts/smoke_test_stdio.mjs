import { spawn } from "node:child_process";

const SMOKE_TIMEOUT_MS = Number.parseInt(process.env.AGENT_COLLAB_SMOKE_TIMEOUT_MS ?? "30000", 10);

const cwd = new URL("../", import.meta.url);
// Spawned through the launcher rather than tsx directly, so the smoke test
// covers the same dependency resolution a real MCP client hits.
const child = spawn("./scripts/run.sh", [], {
  cwd,
  stdio: ["pipe", "pipe", "pipe"]
});

// A server that logs an error and then stalls would otherwise block the run
// forever, since stderr is no longer treated as a failure and a live child
// holds the event loop open. Killing it turns the stall into a failed read.
let timedOut = false;
const watchdog = setTimeout(() => {
  timedOut = true;
  process.exitCode = 1;
  console.error(`smoke test timed out after ${SMOKE_TIMEOUT_MS}ms with no reply; killing the server`);
  child.kill("SIGKILL");
}, SMOKE_TIMEOUT_MS);
watchdog.unref?.();

// The server logs startup facts and warnings on stderr, so stderr is forwarded
// rather than treated as a failure. A dead child is what fails the run --
// unless the death is our own teardown SIGTERM in the finally block below,
// which tsx reports as exit 143. Without the flag, a fully successful run
// still exited 1 by tripping its own dead-child detector.
let shuttingDown = false;
child.stderr.on("data", (chunk) => process.stderr.write(chunk));
child.on("exit", (code) => {
  if (!shuttingDown && code !== null && code !== 0) {
    console.error(`server exited with code ${code}`);
    process.exitCode = 1;
  }
});

function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function readMessage() {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);

    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const marker = buffer.indexOf("\n");
      if (marker === -1) {
        return;
      }
      const body = buffer.subarray(0, marker).toString("utf8").replace(/\r$/, "");
      cleanup();
      resolve(JSON.parse(body));
    };

    const onExit = () => {
      cleanup();
      reject(new Error(
        timedOut ? `server did not answer within ${SMOKE_TIMEOUT_MS}ms` : "server exited before answering"
      ));
    };

    const cleanup = () => {
      child.stdout.off("data", onData);
      child.off("exit", onExit);
    };

    child.stdout.on("data", onData);
    child.on("exit", onExit);
  });
}

try {
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "mcp-server-smoke", version: "0.1.0" }
    }
  });
  console.log(JSON.stringify(await readMessage(), null, 2));

  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  console.log(JSON.stringify(await readMessage(), null, 2));

  send({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} });
  console.log(JSON.stringify(await readMessage(), null, 2));
} finally {
  clearTimeout(watchdog);
  shuttingDown = true;
  child.kill("SIGTERM");
}
