import { spawn } from "node:child_process";

const cwd = new URL("../", import.meta.url);
const child = spawn("./node_modules/.bin/tsx", ["src/server.ts"], {
  cwd,
  stdio: ["pipe", "pipe", "pipe"]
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

    const onError = (chunk) => {
      cleanup();
      reject(new Error(chunk.toString("utf8")));
    };

    const cleanup = () => {
      child.stdout.off("data", onData);
      child.stderr.off("data", onError);
    };

    child.stdout.on("data", onData);
    child.stderr.on("data", onError);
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
      clientInfo: { name: "ts-sdk-smoke", version: "0.1.0" }
    }
  });
  console.log(JSON.stringify(await readMessage(), null, 2));

  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  console.log(JSON.stringify(await readMessage(), null, 2));

  send({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} });
  console.log(JSON.stringify(await readMessage(), null, 2));
} finally {
  child.kill("SIGTERM");
}
