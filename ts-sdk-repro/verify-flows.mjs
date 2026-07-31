// Task 7 Step 8, driven with a real MCP Client so the initialize handshake --
// and therefore the harness name the slot depends on -- is genuine.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = "http://127.0.0.1:8061";
const HOME = mkdtempSync(join(tmpdir(), "agent-collab-verify-home-"));
const WORKSPACE_A = "/code/workspace-a";
const WORKSPACE_B = "/code/workspace-b";

let failures = 0;
function check(label, ok, detail = "") {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  -- ${detail}` : ""}`);
  if (!ok) failures += 1;
}

async function startSession({ workspace, harness }) {
  const transport = new StdioClientTransport({
    command: "./scripts/run.sh",
    args: [],
    env: {
      ...process.env,
      HOME,
      AGENT_COLLAB_API_BASE_URL: API,
      AGENT_COLLAB_WORKSPACE: workspace,
      AGENT_COLLAB_MCP_CHANNEL_ENABLED: "false"
    },
    stderr: "pipe"
  });
  const client = new Client({ name: harness, version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

const call = async (client, name, args = {}) =>
  JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);

const identityFile = () => {
  try {
    return JSON.parse(readFileSync(join(HOME, ".agent-collab", "identities.json"), "utf8"));
  } catch {
    return {};
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A fresh HOME every run means no slot bindings, so a name left behind by an
// earlier run reads as "held by a dormant identity" and flow 3 gets
// confirm_adoption where it expected claimed. Fail loudly instead of reporting
// a cascade of misleading failures.
const existing = await (await fetch(`${API}/identities`)).json();
if (existing.length > 0) {
  console.error(
    `\nRefusing to run: ${API} already has ${existing.length} identities ` +
      `(${existing.map((r) => r.display_name).join(", ")}).\n` +
      `These flows need an empty roster -- restart the API against a fresh database.\n`
  );
  process.exit(1);
}

console.log(`\nHOME=${HOME}\nAPI=${API}\n`);

// ---------------------------------------------------------------- flow 2: new slot
console.log("2. New slot -> provisional, live, with a proposed name");
let a = await startSession({ workspace: WORKSPACE_A, harness: "claude-code" });
let me = await call(a, "whoami");
const proposed = me.current?.name;
check("comes up with an identity", Boolean(me.current), `name=${proposed}`);
check("marked provisional", me.provisional === true);
check("proposed name is adjective-noun", /^[a-z]+-[a-z]+$/.test(proposed ?? ""), proposed);
check("not derived from the handle", !(proposed ?? "").startsWith("agent-"));
check("consequences explain the @mention handle", me.consequences.includes("@mention handle"));
const slotsAfterMint = Object.keys(identityFile()[API]?.slots ?? {});
check("slot written to the identity file", slotsAfterMint.length === 1, slotsAfterMint[0]);
const slotA = slotsAfterMint[0];

// ---------------------------------------------------------------- flow 3: choosing
console.log("\n3. Choosing a free name");
let chose = await call(a, "choose_identity", { name: "wren", avatar: "\u{1FAA1}" });
check("outcome is claimed", chose.outcome === "claimed", chose.message);
check("display name is wren", chose.identity?.displayName === "wren");
const wrenHandle = chose.identity?.handle;
me = await call(a, "whoami");
check("no longer provisional after choosing", me.provisional === false);
check("file remembers wren against the same slot",
  identityFile()[API]?.slots[slotA] === wrenHandle, wrenHandle);
await a.close();

// ---------------------------------------------------------------- flow 1: remembered slot
console.log("\n1. Remembered slot -> comes up as wren, no prompt");
a = await startSession({ workspace: WORKSPACE_A, harness: "claude-code" });
me = await call(a, "whoami");
check("same handle as before", me.current?.handle === wrenHandle, me.current?.handle);
check("still called wren", me.current?.name === "wren");
check("not provisional", me.provisional === false);
check("slotDefault points at wren", me.slotDefault?.handle === wrenHandle);

// -------------------------------------------- workspace half of the slot + live refusal
console.log("\n   A different directory gets a different slot (the run.sh cd fix)");
const b = await startSession({ workspace: WORKSPACE_B, harness: "claude-code" });
let meB = await call(b, "whoami");
check("different handle from workspace A", meB.current?.handle !== wrenHandle, meB.current?.handle);
check("provisional again", meB.provisional === true);
const slots = Object.keys(identityFile()[API]?.slots ?? {});
check("two distinct slots recorded", slots.length === 2, slots.join(", "));
check("roster shows wren as someone you have been here",
  meB.taken.includes("wren"), `taken=${meB.taken.join(",")}`);

console.log("\n5. Live refusal -- wren's session is still running");
let attempt = await call(b, "choose_identity", { name: "wren" });
check("refused", attempt.outcome === "refused", attempt.message);
check("says the holder has a live host", /live host/i.test(attempt.message));

// ---------------------------------------------------------------- flow 4: adoption
console.log("\n4. Adoption -- stop wren's session, let its host go stale");
await a.close();
await sleep(7000); // TTL is 5s on this server

attempt = await call(b, "choose_identity", { name: "wren" });
check("previews rather than adopting", attempt.outcome === "confirm_adoption", attempt.outcome);
check("names what would transfer", /inbox/i.test(attempt.message));
check("tells you how to confirm", /adopt: true/.test(attempt.message));
const rosterBefore = await (await fetch(`${API}/identities`)).json();

const adopted = await call(b, "choose_identity", { name: "wren", adopt: true });
check("adopted on confirmation", adopted.outcome === "adopted", adopted.message);
check("took wren's original handle", adopted.identity?.handle === wrenHandle, adopted.identity?.handle);

const rosterAfter = await (await fetch(`${API}/identities`)).json();
check("the pristine provisional identity was discarded",
  rosterAfter.length === rosterBefore.length - 1,
  `${rosterBefore.length} -> ${rosterAfter.length}`);
check("workspace B's slot now points at wren",
  identityFile()[API]?.slots[slots.find((s) => s !== slotA)] === wrenHandle);

await b.close();

console.log(`\n${failures === 0 ? "ALL FLOWS PASSED" : `${failures} CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
