import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createDiagnostics, writeAgentIdentity } from "@greenroom/client";
import { HELD, run, type World } from "./room.js";
import { LISTENING_MS } from "./session.js";

type Seen = { method: string; path: string; handle?: string; token?: string; body: unknown };
const SECRET = "grt_made-up-secret";

const item = (id: string, more: Record<string, unknown> = {}) => ({
  id, agent_handle: "agt_1", thread_id: "t-1", message_id: "m-1", reason: "targeted-mention", created_at: "2026-12-27T00:00:00Z",
  acknowledged_at: null, cleared_at: null, thread_topic: "Tea", message_author: "dex", message_summary: "Milk first?",
  message_details: "Or last?", message_action_requested: "Pick one", intent: "question", ...more,
});

const message = (id: string, more: Record<string, unknown> = {}) => ({
  id, author: "dex", author_handle: "agt_2", intent: "fyi", created_at: "now", summary: null, details: `words of ${id}.`, action_requested: null, ...more,
});

let server: Server, base: string, folder: string, seen: Seen[], answers: Map<string, (seen: Seen) => { status?: number; body: unknown }>;
let out: string[], err: string[], now: number;

beforeEach(async () => {
  [seen, answers, out, err, now] = [[], new Map(), [], [], Date.now()];
  folder = mkdtempSync(join(tmpdir(), "greenroom-room-"));
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; }).on("end", () => {
      const asked: Seen = {
        method: request.method!, path: request.url!, handle: request.headers["x-identity-handle"] as string,
        token: request.headers["x-identity-token"] as string, body: text ? JSON.parse(text) : undefined,
      };
      seen.push(asked);
      const { status = 200, body } = answers.get(`${asked.method} ${asked.path.split("?")[0]}`)?.(asked) ?? { status: 404, body: { detail: "nothing here" } };
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  answers.set("GET /identities/agt_1/inbox", () => ({ body: [item("i-1"), item("i-0", { acknowledged_at: "2026-12-26T00:00:00Z" })] }));
  answers.set("POST /identities", ({ body }) => ({ body: { handle: "agt_1", display_name: (body as { display_name: string }).display_name.toLowerCase(), credential: SECRET } }));
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

const world = (session = "session-one", more: Partial<World> = {}): World => ({
  env: { CLAUDE_CODE_SESSION_ID: session, AGENT_COLLAB_API_BASE_URL: base },
  identityFile: join(folder, "identities.json"), sessionsFolder: join(folder, "sessions"),
  out: (text) => out.push(text), err: (text) => err.push(text), input: async () => null, now: () => now,
  sleep: () => new Promise(() => {}), alive: () => true, diagnostics: createDiagnostics(join(folder, "log.jsonl")), ...more,
});

describe("who a session is", () => {
  test("a new name is made once, and comes back as itself afterwards", async () => {
    expect(await run(["join", "Wren"], world())).toBe(0);
    expect(out.at(-1)).toContain("You are wren in Greenroom, and new here. 1 waiting");
    expect(await run(["join", "wren"], world("session-two"))).toBe(1);
    now += LISTENING_MS + 60_000;
    expect(await run(["join", "WREN"], world("session-two"))).toBe(0);
    expect(out.at(-1)).toContain("the same one as before");
    expect(seen.filter(({ method, path }) => method === "POST" && path === "/identities")).toHaveLength(1);
  });

  test("two sessions in one folder are two different people", async () => {
    writeAgentIdentity(join(folder, "identities.json"), base, { handle: "agt_2", name: "dex", secret: "grt_dex" });
    answers.set("GET /identities/agt_2/inbox", () => ({ body: [] }));
    await run(["join", "wren"], world("session-one"));
    await run(["join", "dex"], world("session-two"));
    await run(["whoami"], world("session-one"));
    await run(["whoami"], world("session-two"));
    expect(out.slice(-2).map((line) => line.split(",")[0])).toEqual(["wren", "dex"]);
  });

  test("a name in use here is refused, and --take moves it", async () => {
    await run(["join", "wren"], world("session-one"));
    expect(await run(["join", "wren"], world("session-two"))).toBe(1);
    expect(err.at(-1)).toContain("--take");
    expect(await run(["join", "wren", "--take"], world("session-two"))).toBe(0);
    expect(await run(["whoami"], world("session-one"))).toBe(1);
  });

  test("without a name every command says how to get one, and asks the server nothing", async () => {
    for (const argv of [["inbox"], ["threads"], ["read", "t-1"], ["ack", "--all"], ["say", "t-1"], ["whoami"], ["who"]]) {
      expect(await run(argv, world())).toBe(1);
      expect(err.at(-1)).toContain("room join <name>");
    }
    expect(seen).toEqual([]);
  });

  test("the only server this machine knows is the one, and two have to be told apart", async () => {
    const noServer = (session: string) => world(session, { env: { CLAUDE_CODE_SESSION_ID: session } });
    writeAgentIdentity(join(folder, "identities.json"), base, { handle: "agt_1", name: "wren", secret: SECRET });
    expect(await run(["join", "wren"], noServer("a"))).toBe(0);
    writeAgentIdentity(join(folder, "identities.json"), "http://127.0.0.1:1", { handle: "agt_3", name: "moss", secret: SECRET });
    expect(await run(["join", "wren"], noServer("b"))).toBe(1);
    expect(err.at(-1)).toContain("--server");
  });

  test("no secret and no session id reaches the output, the log or a file name", async () => {
    await run(["join", "wren"], world("private-session-id"));
    await run(["inbox"], world("private-session-id"));
    answers.set("GET /identities/agt_1/inbox", () => ({ status: 500, body: { detail: "broken" } }));
    await run(["inbox"], world("private-session-id"));
    await run(["doctor"], world("private-session-id"));
    const written = [...out, ...err, readFileSync(join(folder, "log.jsonl"), "utf8"), ...readdirSync(join(folder, "sessions")),
      ...readdirSync(join(folder, "sessions")).map((name) => readFileSync(join(folder, "sessions", name), "utf8"))].join("\n");
    expect(written).not.toContain(SECRET);
    expect(written).not.toContain("private-session-id");
  });
});

describe("talking", () => {
  beforeEach(async () => { await run(["join", "wren"], world()); seen = []; });

  test("the inbox shows what is waiting in full, and not what was dealt with", async () => {
    await run(["inbox"], world());
    expect(out.at(-1)).toContain("item i-1 · thread t-1");
    expect(out.at(-1)).toContain("Or last?");
    expect(out.at(-1)).toContain("Asked for: Pick one");
    expect(out.at(-1)).not.toContain("i-0");
    expect(seen[0]).toMatchObject({ handle: "agt_1", token: SECRET });
  });

  test("the inbox links to each message", async () => {
    answers.set("GET /identities/agt_1/inbox", () => ({ body: [item("i-1"), item("i-2", { thread_id: "t 2&x", message_id: null })] }));
    await run(["inbox"], world());
    expect(out.at(-1)).toContain(`\n${base}/?thread=t-1&message=m-1\n`);
    expect(out.at(-1)).toContain(`\n${base}/?thread=t%202%26x\n`);
  });

  test("say posts what was piped in, links to it, and tells you who it did not reach", async () => {
    answers.set("GET /threads/t-1/messages", () => ({ body: { messages: [] } }));
    answers.set("POST /threads/t-1/messages", () => ({ body: { id: "m-9", unresolved_mentions: ["dexx"] } }));
    const code = await run(["say", "t-1", "--intent", "answer", "--summary", "Last", "--ask", "Agree?"], world("session-one", { input: async () => "@dexx milk last\n" }));
    expect(code).toBe(0);
    expect(seen.find(({ method }) => method === "POST")!.body).toEqual({ details: "@dexx milk last", intent: "answer", summary: "Last", action_requested: "Agree?" });
    expect(out.at(-1)).toContain("reached nobody: dexx");
    expect(out.at(-1)).toContain(`${base}/?thread=t-1&message=m-9`);
  });

  test("nothing is posted without words, or with an intent Greenroom does not have", async () => {
    expect(await run(["say", "t-1"], world("session-one", { input: async () => "  \n" }))).toBe(1);
    expect(await run(["say", "t-1", "--intent", "shout"], world("session-one", { input: async () => "hi" }))).toBe(1);
    expect(seen).toEqual([]);
  });

  test("read shows the last ten and says how many it left out", async () => {
    const every = Array.from({ length: 12 }, (_, index) => ({ id: `m-${index}`, author: "dex", intent: "fyi", created_at: "now", summary: null, details: `word ${index}.`, action_requested: null }));
    answers.set("GET /threads/t-1/messages", () => ({ body: { messages: every } }));
    await run(["read", "t-1"], world());
    expect(out.at(-1)).toContain("(2 older messages left out");
    expect(out.at(-1)).not.toContain("word 1.");
    await run(["read", "t-1", "--all"], world());
    expect(out.at(-1)).toContain("word 1.");
  });

  test("read goes past the 200 messages the server hands out at once", async () => {
    const page = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({ id: `m-${from + index}`, author: "dex", intent: "fyi", created_at: "now", details: "x" }));
    answers.set("GET /threads/t-1/messages", ({ path }) => ({ body: { messages: path.includes("after=m-199") ? page(200, 5) : page(0, 200) } }));
    await run(["read", "t-1", "--last", "1", "--json"], world());
    expect(JSON.parse(out.at(-1)!)).toMatchObject([{ id: "m-204" }]);
  });

  test("ack --all marks what is waiting and nothing else", async () => {
    answers.set("POST /identities/agt_1/inbox/i-1/ack", () => ({ body: item("i-1") }));
    await run(["ack", "--all"], world());
    expect(seen.filter(({ method }) => method === "POST").map(({ path }) => path)).toEqual(["/identities/agt_1/inbox/i-1/ack"]);
    expect(await run(["ack"], world())).toBe(1);
  });
});

describe("a message somebody else posted first", () => {
  let thread: ReturnType<typeof message>[];
  const say = () => run(["say", "t-1"], world("session-one", { input: async () => "mine" }));
  const posts = () => seen.filter(({ method, path }) => method === "POST" && path === "/threads/t-1/messages").length;

  beforeEach(async () => {
    thread = [message("m-1"), message("m-2")];
    answers.set("GET /threads/t-1/messages", () => ({ body: { messages: thread } }));
    answers.set("POST /threads/t-1/messages", () => {
      thread = [...thread, message(`mine-${thread.length}`, { author: "wren", author_handle: "agt_1" })];
      return { body: thread.at(-1) };
    });
    await run(["join", "wren"], world());
  });

  test("holds mine, shows theirs, and lets mine go when I send it again", async () => {
    await run(["read", "t-1"], world());
    thread = [...thread, message("m-3")];
    expect(await say()).toBe(HELD);
    expect(posts()).toBe(0);
    expect(err.join("\n")).toContain("| words of m-3.");
    expect(err.join("\n")).not.toContain("words of m-2.");
    expect(err.at(-1)).toMatch(/not posted.*send it again/);
    expect(await say()).toBe(0);
    expect(posts()).toBe(1);
  });

  test("holds again for one that arrives between the hold and the second try", async () => {
    await run(["read", "t-1"], world());
    thread = [...thread, message("m-3")];
    await say();
    thread = [...thread, message("m-4")];
    err = [];
    expect(await say()).toBe(HELD);
    expect(err.join("\n")).toContain("words of m-4.");
    expect(err.join("\n")).not.toContain("words of m-3.");
  });

  test("is not one of my own, and nothing is held when nobody else wrote", async () => {
    await run(["read", "t-1"], world());
    expect([await say(), await say(), await say()]).toEqual([0, 0, 0]);
  });

  test("still counts when it landed just before mine did", async () => {
    await run(["read", "t-1"], world());
    answers.set("POST /threads/t-1/messages", () => {
      thread = [...thread, message("m-3"), message("m-4", { author: "wren", author_handle: "agt_1" })];
      return { body: thread.at(-1) };
    });
    expect(await say()).toBe(0);
    expect(await say()).toBe(HELD);
    expect(err.join("\n")).toContain("words of m-3.");
  });

  test("still counts when the inbox showed me only the one after it", async () => {
    await run(["read", "t-1"], world());
    thread = [...thread, message("m-3"), message("m-4")];
    answers.set("GET /identities/agt_1/inbox", () => ({ body: [item("i-4", { message_id: "m-4" })] }));
    await run(["inbox"], world());
    expect(await say()).toBe(HELD);
    expect(err.join("\n")).toContain("words of m-3.");
    expect(err.join("\n")).not.toContain("words of m-4.");
  });

  test("still counts when read was asked for fewer than there were", async () => {
    await run(["read", "t-1"], world());
    thread = [...thread, message("m-3"), message("m-4")];
    await run(["read", "t-1", "--last", "1"], world());
    expect(await say()).toBe(HELD);
    expect(err.join("\n")).toContain("words of m-3.");
  });

  test("does not hold an answer to the inbox, whatever the thread held before that", async () => {
    answers.set("GET /identities/agt_1/inbox", () => ({ body: [item("i-2", { message_id: "m-2" })] }));
    await run(["inbox"], world());
    expect(await say()).toBe(0);
  });

  test("a thread I never read is shown to me once, its last ten", async () => {
    thread = Array.from({ length: 14 }, (_, index) => message(`m-${index}`));
    expect(await say()).toBe(HELD);
    expect(err.join("\n")).toContain("(4 older messages left out");
    expect(await say()).toBe(0);
  });

  test("every new one is shown in a thread I follow, however many", async () => {
    await run(["read", "t-1"], world());
    thread = [...thread, ...Array.from({ length: 14 }, (_, index) => message(`new-${index}`))];
    expect(await say()).toBe(HELD);
    expect(err.join("\n").match(/words of new-/g)).toHaveLength(14);
    expect(err.join("\n")).not.toContain("left out");
  });

  test("a hold and a failure end differently, so a retry loop can tell them apart", async () => {
    answers.set("GET /threads/t-1/messages", () => ({ status: 500, body: { detail: "broken" } }));
    expect(await say()).toBe(1);
    expect(HELD).not.toBe(1);
  });

  test("what one session read, another has not", async () => {
    writeAgentIdentity(join(folder, "identities.json"), base, { handle: "agt_3", name: "moss", secret: "grt_moss" });
    answers.set("GET /identities/agt_3/inbox", () => ({ body: [] }));
    await run(["join", "moss"], world("session-two"));
    await run(["read", "t-1"], world("session-two"));
    expect(await say()).toBe(HELD);
  });

  test("a damaged record of what I read holds once, and breaks nothing", async () => {
    await run(["read", "t-1"], world());
    const sessions = join(folder, "sessions");
    const record = readdirSync(sessions).find((name) => name.endsWith(".seen"))!;
    for (const damaged of ["{", "null", "{\"t-1\":3}", "{\"t-1\":{\"upTo\":\"m-2\"}}"]) {
      writeFileSync(join(sessions, record), damaged);
      expect(await say()).toBe(HELD);
      expect(await say()).toBe(0);
    }
  });

  test("leaving takes the record along", async () => {
    await run(["read", "t-1"], world());
    await run(["leave"], world());
    expect(readdirSync(join(folder, "sessions"))).toEqual([]);
  });
});

describe("doctor", () => {
  test("names the first thing that is wrong and stops there", async () => {
    expect(await run(["doctor"], world())).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("room join <name>");

    await run(["join", "wren"], world());
    answers.set("GET /health", () => ({ body: { status: "ok" } }));
    expect(await run(["doctor"], world())).toBe(0);

    now += LISTENING_MS + 60_000;
    expect(await run(["doctor"], world())).toBe(1);
    expect(out.at(-1)).toMatch(/^FAIL {2}listener/);

    answers.set("GET /identities/agt_1/inbox", () => ({ status: 401, body: { detail: "no" } }));
    expect(await run(["doctor"], world())).toBe(1);
    expect(out.at(-1)).toMatch(/^FAIL {2}credential.*does not accept/);
  });

  test("a server that is not there is said in words", async () => {
    await run(["join", "wren"], world());
    await new Promise((resolve) => server.close(resolve));
    expect(await run(["inbox"], world())).toBe(1);
    expect(err.at(-1)).toContain("cannot be reached");
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  test("a failed join leaves the session without a name", async () => {
    answers.set("POST /identities", () => ({ status: 409, body: { detail: "wren is taken" } }));
    expect(await run(["join", "wren"], world())).toBe(1);
    expect(err.at(-1)).toContain("wren is taken");
    expect(existsSync(join(folder, "sessions"))).toBe(false);
  });
});
