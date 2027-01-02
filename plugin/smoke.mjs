// Proves a built plugin works with nothing beside it: node plugin/smoke.mjs <built plugin directory>
// Runs its real files from an empty folder against a pretend Greenroom.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const plugin = resolve(process.argv[2] ?? "");
const folder = mkdtempSync(join(tmpdir(), "greenroom-smoke-"));
const inbox = [];
const messages = Array.from({ length: 150 }, (_, index) => ({
  id: `m-${index}`, author: "dex", intent: "fyi", created_at: "now", summary: null, details: "word ".repeat(300), action_requested: null,
}));
const server = createServer((request, response) => {
  request.resume().on("end", () => {
    const body = request.url.startsWith("/threads/") ? (request.method === "POST" ? { id: "mine" } : { messages })
      : request.url === "/identities" ? { handle: "agt_1", display_name: "wren", credential: "grt_smoke" }
      : request.url === "/health" ? { status: "ok" } : inbox;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const env = {
  PATH: process.env.PATH, HOME: folder, CLAUDE_CODE_SESSION_ID: "smoke",
  AGENT_COLLAB_API_BASE_URL: `http://127.0.0.1:${server.address().port}`,
};
function start(file, args = [], stdin = "ignore") {
  const child = spawn(file, args, { cwd: folder, env, stdio: [stdin, "pipe", "pipe"] });
  const said = { out: "", err: "" };
  child.stdout.on("data", (chunk) => { said.out += chunk; });
  child.stderr.on("data", (chunk) => { said.err += chunk; });
  return { child, said, ended: new Promise((done) => child.on("close", (code) => done({ code, ...said }))) };
}
const room = (...args) => start(join(plugin, "bin/room"), args).ended;
function say(text) {
  const { child, ended } = start(join(plugin, "bin/room"), ["say", "t-1"], "pipe");
  child.stdin.end(text);
  return ended;
}

let failed = false;
function check(label, passed, detail = "") {
  console.log(`${passed ? "ok:  " : "FAIL:"} ${label}${passed ? "" : `\n      | ${detail}`}`);
  failed ||= !passed;
}

const listener = start(join(plugin, "lib/listen.sh"));
await sleep(1_500);
check("the listener says nothing in a session without a name", listener.said.out === "" && listener.child.exitCode === null, listener.said.out);

const joined = await room("join", "wren");
check("room joins", joined.code === 0 && joined.out.includes("You are wren"), joined.err);

const long = await room("read", "t-1", "--all", "--json");
let count = 0;
try { count = JSON.parse(long.out).length; } catch { /* Said below: a cut answer does not parse. */ }
check("a long thread comes out whole through a pipe", count === messages.length, `${long.out.length} characters`);

messages.push({ ...messages[0], id: "m-new", details: "Milk last." });
const held = await say("Milk first.");
check("room say holds a message when somebody else posted first", held.code === 3 && held.err.includes("| Milk last."), held.err || held.out);
const sent = await say("Milk first, and here is why.");
check("room say posts it the second time, with a link", sent.code === 0 && sent.out.includes("/?thread=t-1&message=mine"), sent.err);

inbox.push({ id: "i-1", thread_id: "t-1", intent: "question", message_author: "dex", thread_topic: "Tea", message_summary: "Milk first?" });
for (let tries = 0; tries < 60 && !listener.said.out; tries++) await sleep(500);
check("the listener speaks up after joining, with no restart", listener.said.out.startsWith("Greenroom: question from dex"), listener.said.out || "it said nothing");

const health = await room("doctor");
check("room doctor passes", health.code === 0, health.out);

listener.child.kill();
server.close();
process.exit(failed ? 1 : 0);
