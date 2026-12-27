// src/room/src/cli.ts
import { homedir as homedir2 } from "node:os";
import { join as join4 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// src/greenroom-client/dist/api.js
var ApiError = class extends Error {
  status;
  detail;
  constructor(status, detail) {
    super(`Greenroom API responded ${status}`);
    this.status = status;
    this.detail = detail;
    this.name = "ApiError";
  }
};
async function request(url, path, init, options, diagnostics) {
  const headers = new Headers(init.headers);
  if (options) {
    headers.set("X-Identity-Handle", options.handle);
    headers.set("X-Identity-Token", options.token);
  }
  if (init.body !== void 0)
    headers.set("content-type", "application/json");
  const response = await fetch(url, { ...init, headers });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    (diagnostics ?? options?.diagnostics)?.log("api.error", {
      method: init.method ?? "GET",
      path: path.split("?")[0],
      status: response.status
    });
    throw new ApiError(response.status, payload?.detail ?? payload);
  }
  return payload;
}
async function mintIdentity(apiBaseUrl, displayName, diagnostics) {
  return request(`${apiBaseUrl}/identities`, "/identities", {
    method: "POST",
    body: JSON.stringify({ display_name: displayName })
  }, void 0, diagnostics);
}
async function getHealth(apiBaseUrl, diagnostics) {
  await request(`${apiBaseUrl}/health`, "/health", { method: "GET" }, void 0, diagnostics);
}
async function getIdentities(apiBaseUrl, identityHandle, identityToken, diagnostics) {
  const options = identityHandle && identityToken ? { apiBaseUrl, handle: identityHandle, token: identityToken, diagnostics } : void 0;
  return request(`${apiBaseUrl}/identities`, "/identities", { method: "GET" }, options, diagnostics);
}
async function listThreads(o) {
  return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "GET" }, o);
}
async function listMessagesAfter(o, threadId, after) {
  const query = after ? `?after=${encodeURIComponent(after)}&limit=200` : "?limit=200";
  const path = `/threads/${encodeURIComponent(threadId)}/messages`;
  return request(`${o.apiBaseUrl}${path}${query}`, path, { method: "GET" }, o);
}
async function postMessage(o, threadId, body2) {
  const path = `/threads/${encodeURIComponent(threadId)}/messages`;
  return request(`${o.apiBaseUrl}${path}`, path, {
    method: "POST",
    body: JSON.stringify(body2)
  }, o);
}
async function createThread(o, body2) {
  return request(`${o.apiBaseUrl}/threads`, "/threads", { method: "POST", body: JSON.stringify(body2) }, o);
}
async function listInbox(o) {
  const path = `/identities/${encodeURIComponent(o.handle)}/inbox`;
  return request(`${o.apiBaseUrl}${path}`, path, { method: "GET" }, o);
}
async function acknowledgeInboxItem(o, itemId) {
  const path = `/identities/${encodeURIComponent(o.handle)}/inbox/${encodeURIComponent(itemId)}/ack`;
  return request(`${o.apiBaseUrl}${path}`, path, { method: "POST" }, o);
}

// src/greenroom-client/dist/credentials.js
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
var CredentialStoreError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "CredentialStoreError";
  }
};
function defaultIdentityFilePath() {
  return join(homedir(), ".agent-collab", "identities.json");
}
function readAll(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw new CredentialStoreError(`could not read identity file at ${path}: ${error.message}`);
  }
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CredentialStoreError(`identity file at ${path} does not contain a JSON object`);
  }
  return parsed;
}
var agentSlot = (name) => `peer:${name}`;
var sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
function findAgentIdentity(path, apiBaseUrl, name) {
  const entry = readAll(path)[apiBaseUrl];
  const roster = entry?.roster ?? [];
  const slot = Object.keys(entry?.slots ?? {}).find((key) => sameName(key, agentSlot(name)));
  const handle = slot ? entry?.slots?.[slot] : roster.find((row) => sameName(row.name, name))?.handle;
  const secret = handle ? entry?.credentials?.[handle] : void 0;
  if (!handle || !secret)
    return null;
  return { handle, secret, name: roster.find((row) => row.handle === handle)?.name ?? name };
}
function writeAgentIdentity(path, apiBaseUrl, identity) {
  const all = readAll(path);
  const entry = all[apiBaseUrl] ?? {};
  const others = (entry.roster ?? []).filter((row) => row.handle !== identity.handle);
  all[apiBaseUrl] = {
    ...entry,
    slots: { ...entry.slots ?? {}, [agentSlot(identity.name)]: identity.handle },
    roster: [...others, { handle: identity.handle, name: identity.name, avatar: null, lastSeenSlot: null }],
    credentials: { ...entry.credentials ?? {}, [identity.handle]: identity.secret }
  };
  mkdirSync(dirname(path), { recursive: true, mode: 448 });
  const next = `${path}.${process.pid}.new`;
  writeFileSync(next, `${JSON.stringify(all, null, 2)}
`, { mode: 384 });
  renameSync(next, path);
}
function knownServers(path) {
  return Object.keys(readAll(path));
}

// src/greenroom-client/dist/diagnostics.js
import { appendFileSync, chmodSync as chmodSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync2 } from "node:fs";
import { dirname as dirname2 } from "node:path";
var SECRET_PATTERN = /grt_[A-Za-z0-9_-]+/g;
var SECRET_KEYS = /* @__PURE__ */ new Set(["token", "secret", "credential", "authorization", "x-identity-token"]);
function redact(value) {
  if (typeof value === "string")
    return value.replace(SECRET_PATTERN, "grt_***");
  if (Array.isArray(value))
    return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => SECRET_KEYS.has(key.toLowerCase()) ? [key, "grt_***"] : [key, redact(entry)]));
  }
  return value;
}
function createDiagnostics(path) {
  let disabled = path === null;
  let modeEnsured = false;
  return {
    log(kind, detail) {
      if (disabled || !path)
        return;
      try {
        const event = {
          at: (/* @__PURE__ */ new Date()).toISOString(),
          // `kind` is caller-supplied free text and gets the same redaction
          // as `detail`; a sink that redacts only some of its arguments is a
          // suggestion, not a sink.
          kind: redact(kind),
          ...detail ? { detail: redact(detail) } : {}
        };
        mkdirSync2(dirname2(path), { recursive: true, mode: 448 });
        appendFileSync(path, `${JSON.stringify(event)}
`, { mode: 384 });
        if (!modeEnsured) {
          chmodSync2(path, 384);
          modeEnsured = true;
        }
      } catch {
        disabled = true;
      }
    },
    tail(count) {
      if (!path)
        return [];
      try {
        return readFileSync2(path, "utf8").split("\n").filter((line) => line.trim().length > 0).map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        }).filter((event) => event !== null).slice(-count);
      } catch {
        return [];
      }
    }
  };
}

// src/room/src/room.ts
import { parseArgs } from "node:util";

// src/room/src/format.ts
var SHOWN = 240;
function oneLine(text, limit = SHOWN) {
  const flat = (text ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}\u2026` : flat;
}
var waiting = (items) => items.filter((item) => !item.acknowledged_at && !item.cleared_at);
function announce(items) {
  if (items.length > 3) {
    const authors = [...new Set(items.map((item) => oneLine(item.message_author, 40) || "somebody"))].join(", ");
    return `Greenroom: ${items.length} new messages, from ${authors}. Read them with: room inbox`;
  }
  return items.map((item) => `Greenroom: ${item.intent ?? "fyi"} from ${oneLine(item.message_author, 40) || "somebody"} in "${oneLine(item.thread_topic, 80)}": ${oneLine(item.message_summary || item.message_details)} (read it with: room inbox)`).join("\n");
}
var quoted = (text) => text.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").split("\n").map((line) => `| ${line}`.trimEnd()).join("\n");
var body = (parts) => quoted([
  parts.summary ? `**${oneLine(parts.summary, 600)}**` : null,
  parts.details,
  parts.ask ? `Asked for: ${oneLine(parts.ask, 600)}` : null
].filter(Boolean).join("\n\n"));
function inboxText(items) {
  if (items.length === 0) return "Nothing is waiting for you.";
  return items.map((item) => [
    `## ${item.intent ?? "fyi"} from ${oneLine(item.message_author, 40)} in "${oneLine(item.thread_topic, 200)}"`,
    `item ${item.id} \xB7 thread ${item.thread_id} \xB7 ${item.created_at}`,
    "",
    body({ summary: item.message_summary, details: item.message_details, ask: item.message_action_requested })
  ].join("\n")).join("\n\n");
}
function messagesText(messages, leftOut) {
  const older = leftOut > 0 ? [`(${leftOut} older messages left out; --all shows them)`] : [];
  return [...older, ...messages.map((message) => [
    `## ${message.intent} from ${oneLine(message.author, 40)}`,
    `message ${message.id} \xB7 ${message.created_at}`,
    "",
    body({ summary: message.summary, details: message.details, ask: message.action_requested })
  ].join("\n"))].join("\n\n");
}
var threadsText = (threads) => threads.length === 0 ? "No open threads." : threads.map((thread) => `${thread.id}  ${oneLine(thread.topic, 90)}  (${thread.message_count} messages, last ${thread.latest_message_at ?? thread.created_at})`).join("\n");

// src/room/src/listen.ts
var LOOK_EVERY_MS = 15e3;
var OUTAGE_MS = 10 * 6e4;
async function listen(world) {
  const told = /* @__PURE__ */ new Set();
  let failingSince = null, outageTold = false;
  while (world.stillHere()) {
    try {
      const fresh = waiting(await world.inbox()).filter((item) => !told.has(item.id));
      if (failingSince !== null) world.log("listen.recovered", { after_s: Math.round((world.now() - failingSince) / 1e3) });
      if (outageTold) world.say("Greenroom: the server answers again.");
      [failingSince, outageTold] = [null, false];
      if (fresh.length > 0) world.say(announce(fresh));
      for (const item of fresh) told.add(item.id);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      if (failingSince === null) world.log("listen.failed", { reason, next: "it looks again every 15 s; room doctor says what is wrong" });
      failingSince ??= world.now();
      if (!outageTold && world.now() - failingSince >= OUTAGE_MS) {
        world.say(`Greenroom: no answer for ${OUTAGE_MS / 6e4} minutes (${reason}), so messages may be waiting. Check with: room doctor`);
        outageTold = true;
      }
    }
    if (world.stillHere()) world.looked();
    await world.sleep(LOOK_EVERY_MS);
  }
}

// src/room/src/session.ts
import { createHash } from "node:crypto";
import { mkdirSync as mkdirSync3, readFileSync as readFileSync3, readdirSync, renameSync as renameSync2, rmSync, statSync, utimesSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
var LISTENING_MS = 9e4;
var Sessions = class {
  constructor(folder2, now = Date.now) {
    this.folder = folder2;
    this.now = now;
  }
  folder;
  now;
  file(sessionId) {
    return join2(this.folder, `${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}.json`);
  }
  read(sessionId) {
    return readBinding(this.file(sessionId));
  }
  bind(sessionId, binding) {
    mkdirSync3(this.folder, { recursive: true, mode: 448 });
    const file = this.file(sessionId);
    writeFileSync2(`${file}.new`, `${JSON.stringify(binding)}
`, { mode: 384 });
    renameSync2(`${file}.new`, file);
  }
  release(sessionId) {
    this.releaseFile(this.file(sessionId));
  }
  releaseFile(file) {
    rmSync(file, { force: true });
  }
  touch(sessionId) {
    const at = new Date(this.now());
    utimesSync(this.file(sessionId), at, at);
  }
  /** How long ago this session's listener last looked, or null when the session has no name. */
  quietForMs(sessionId) {
    return ageOf(this.file(sessionId), this.now());
  }
  /** The files of other sessions that answer to the same name. */
  othersNamed(sessionId, wanted) {
    let names;
    try {
      names = readdirSync(this.folder);
    } catch {
      return [];
    }
    return names.filter((name) => name.endsWith(".json")).map((name) => join2(this.folder, name)).filter((file) => file !== this.file(sessionId)).filter((file) => {
      const other = readBinding(file);
      return other?.apiBaseUrl === wanted.apiBaseUrl && other.name.toLowerCase() === wanted.name.toLowerCase();
    }).map((file) => ({ file, listening: (ageOf(file, this.now()) ?? Infinity) < LISTENING_MS }));
  }
};
function readBinding(file) {
  try {
    const { name, apiBaseUrl } = JSON.parse(readFileSync3(file, "utf8"));
    return typeof name === "string" && typeof apiBaseUrl === "string" ? { name, apiBaseUrl } : null;
  } catch {
    return null;
  }
}
function ageOf(file, now) {
  try {
    return now - statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

// src/room/src/room.ts
var DEFAULT_SERVER = "http://127.0.0.1:8060";
var INTENTS = ["fyi", "question", "answer", "handoff"];
var RECENT = 10;
var ANSWER_MS = 3e4;
var USAGE = `room: talk in Greenroom from an agent's shell

  room join <name>               be somebody in this session; a name this machine already has keeps its inbox
  room whoami                    who this session is
  room inbox                     what is waiting for you, in full
  room ack <item> | --all        mark it dealt with
  room threads                   the open threads
  room read <thread>             its last ${RECENT} messages; --last <n> or --all for more
  room say <thread>              post; the message is read from standard input
      --intent ${INTENTS.join("|")}   --summary <one line>   --ask <what you want back>
  room open <topic>              start a thread; --summary <one line>   --tag <tag>
  room who                       everybody Greenroom knows
  room leave                     stop being somebody in this session
  room doctor                    check the connection, in the order it tends to break

--json prints what the server sent. --server <url> picks the server when joining.`;
var RoomError = class extends Error {
};
function sessionIdOf({ env }) {
  const id = env.CLAUDE_CODE_SESSION_ID?.trim() || env.GREENROOM_SESSION?.trim();
  if (!id) throw new RoomError("this shell does not say which session it is in; outside Claude Code, set GREENROOM_SESSION to a name of your own");
  return id;
}
var tidy = (url) => url.trim().replace(/\/+$/, "");
function serverFor(world, said) {
  const named = said ?? world.env.AGENT_COLLAB_API_BASE_URL;
  if (named?.trim()) return tidy(named);
  const known = knownServers(world.identityFile);
  if (known.length > 1) throw new RoomError(`this machine knows ${known.length} servers; say which with --server: ${known.join(", ")}`);
  return known[0] ?? DEFAULT_SERVER;
}
function me(world, sessions) {
  const sessionId = sessionIdOf(world);
  const binding = sessions.read(sessionId);
  if (!binding) throw new RoomError("this session has no name yet; run: room join <name>");
  const identity = findAgentIdentity(world.identityFile, binding.apiBaseUrl, binding.name);
  if (!identity) throw new RoomError(`this machine holds no credential for ${binding.name} any more; run: room join <name>`);
  return { sessionId, binding, api: { apiBaseUrl: binding.apiBaseUrl, handle: identity.handle, token: identity.secret, diagnostics: world.diagnostics } };
}
async function join3(world, sessions, name, flags) {
  if (!name?.trim()) throw new RoomError("say who you are: room join <name>");
  const sessionId = sessionIdOf(world), apiBaseUrl = serverFor(world, flags.server);
  const others = sessions.othersNamed(sessionId, { name, apiBaseUrl });
  if (others.some((other) => other.listening) && !flags.take) {
    throw new RoomError(`another session on this machine is ${name} right now; pick another name, or take it over with --take if that session is yours and gone`);
  }
  let identity = findAgentIdentity(world.identityFile, apiBaseUrl, name);
  const known = identity !== null;
  if (!identity) {
    const made = await mintIdentity(apiBaseUrl, name.trim(), world.diagnostics);
    identity = { handle: made.handle, name: made.display_name, secret: made.credential };
    writeAgentIdentity(world.identityFile, apiBaseUrl, identity);
  }
  const items = waiting(await listInbox({ apiBaseUrl, handle: identity.handle, token: identity.secret, diagnostics: world.diagnostics }));
  for (const other of others) sessions.releaseFile(other.file);
  sessions.bind(sessionId, { name: identity.name, apiBaseUrl });
  return `You are ${identity.name} in Greenroom, ${known ? "the same one as before" : "and new here"}. ${items.length} waiting in your inbox. New messages will reach this session by themselves.`;
}
async function doctor(world, sessions) {
  const check = async (label, run2) => {
    try {
      world.out(`ok    ${label}: ${await run2()}`);
      return true;
    } catch (error) {
      world.out(`FAIL  ${label}: ${explain(error)}`);
      return false;
    }
  };
  let who;
  const steps = [
    ["session", () => {
      who = me(world, sessions);
      return `you are ${who.binding.name}`;
    }],
    ["server", async () => {
      await getHealth(who.binding.apiBaseUrl, world.diagnostics);
      return `${who.binding.apiBaseUrl} answers`;
    }],
    ["credential", async () => `accepted, ${waiting(await listInbox(who.api)).length} waiting`],
    ["listener", () => {
      const quiet = sessions.quietForMs(who.sessionId) ?? Infinity;
      if (quiet >= LISTENING_MS) throw new RoomError(`it last looked ${Math.round(quiet / 1e3)} s ago, so nothing will wake this session; start a new Claude Code session with the greenroom plugin on (claude --resume keeps this conversation)`);
      return `looked ${Math.round(quiet / 1e3)} s ago`;
    }]
  ];
  for (const [label, run2] of steps) if (!await check(label, run2)) return 1;
  return 0;
}
async function say(world, who, thread, flags) {
  if (!thread) throw new RoomError("say where: room say <thread>; room threads lists them");
  const intent = flags.intent ?? "fyi";
  if (!INTENTS.includes(intent)) throw new RoomError(`--intent is one of ${INTENTS.join(", ")}`);
  const details = (await world.input())?.trim();
  if (!details) throw new RoomError("the message is empty; pipe it in: room say <thread> --summary '...' <<'EOF'");
  const posted = await postMessage(who.api, thread, {
    details,
    intent,
    summary: flags.summary ?? null,
    action_requested: flags.ask ?? null
  });
  const missed = posted.unresolved_mentions ?? [];
  return `Posted as ${who.binding.name}, message ${posted.id}.${missed.length > 0 ? ` These names reached nobody: ${missed.join(", ")}. room who lists the real ones.` : ""}`;
}
async function allMessages(api, thread) {
  const messages = [];
  for (; ; ) {
    const page = (await listMessagesAfter(api, thread, messages.at(-1)?.id)).messages;
    messages.push(...page);
    if (page.length < 200) return messages;
  }
}
async function ack(who, items, all) {
  const ids = all ? waiting(await listInbox(who.api)).map((item) => item.id) : items;
  if (ids.length === 0 && !all) throw new RoomError("say which: room ack <item>, or --all; room inbox shows the items");
  for (const id of ids) await acknowledgeInboxItem(who.api, id);
  return `${ids.length} marked dealt with.`;
}
function explain(error) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Greenroom does not accept this identity's credential any more; somebody may have adopted the name. room join <another name> makes a new one";
    const detail = typeof error.detail === "string" ? error.detail : JSON.stringify(error.detail);
    return `Greenroom answered ${error.status}: ${oneLine(detail, 300)}`;
  }
  if (error instanceof TypeError) return "Greenroom cannot be reached; check that the server is up and that this machine is on its network";
  return error instanceof Error ? error.message : "something failed without saying what";
}
async function run(argv, world) {
  const sessions = new Sessions(world.sessionsFolder, world.now);
  try {
    const { positionals: [verb, ...rest], values: flags } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        all: { type: "boolean" },
        ask: { type: "string" },
        help: { type: "boolean", short: "h" },
        intent: { type: "string" },
        json: { type: "boolean" },
        last: { type: "string" },
        server: { type: "string" },
        summary: { type: "string" },
        tag: { type: "string", multiple: true },
        take: { type: "boolean" }
      }
    });
    if (flags.help || !verb || verb === "help") {
      world.out(USAGE);
      return verb || flags.help ? 0 : 2;
    }
    const show = (value, text) => world.out(flags.json ? JSON.stringify(value, null, 1) : text);
    if (verb === "join") world.out(await join3(world, sessions, rest[0], flags));
    else if (verb === "leave") {
      sessions.release(sessionIdOf(world));
      world.out("This session has no name in Greenroom now. The name and its inbox are kept for next time.");
    } else if (verb === "doctor") return await doctor(world, sessions);
    else if (verb === "session-file") world.out(sessions.file(sessionIdOf(world)));
    else if (verb === "whoami") {
      const { binding } = me(world, sessions);
      show(binding, `${binding.name}, on ${binding.apiBaseUrl}`);
    } else if (verb === "listen") await listenHere(world, sessions);
    else if (verb === "inbox") {
      const items = waiting(await listInbox(me(world, sessions).api));
      show(items, inboxText(items));
    } else if (verb === "ack") world.out(await ack(me(world, sessions), rest, flags.all));
    else if (verb === "threads") {
      const threads = (await listThreads(me(world, sessions).api)).filter((thread) => thread.status === "open");
      show(threads, threadsText(threads));
    } else if (verb === "read") {
      if (!rest[0]) throw new RoomError("say which: room read <thread>; room threads lists them");
      const last = flags.last === void 0 ? RECENT : Number(flags.last);
      if (!Number.isInteger(last) || last < 1) throw new RoomError("--last takes a whole number, 1 or more");
      const every = await allMessages(me(world, sessions).api, rest[0]);
      const messages = flags.all ? every : every.slice(-last);
      show(messages, messagesText(messages, every.length - messages.length));
    } else if (verb === "say") world.out(await say(world, me(world, sessions), rest[0], flags));
    else if (verb === "open") {
      const topic = rest.join(" ").trim();
      if (!topic || !flags.summary) throw new RoomError("a thread needs both: room open <topic> --summary <one line>");
      const thread = await createThread(me(world, sessions).api, { topic, summary: flags.summary, tags: flags.tag ?? [] });
      show(thread, `Opened ${thread.id}. Nobody is told until you name them in a message: room say ${thread.id}`);
    } else if (verb === "who") {
      const { api } = me(world, sessions);
      const people = (await getIdentities(api.apiBaseUrl, api.handle, api.token, world.diagnostics)).filter((person) => !person.provisional);
      show(people, people.map((person) => person.display_name).join("\n"));
    } else throw new RoomError(`there is no "${oneLine(verb, 40)}"; room --help lists what there is`);
    return 0;
  } catch (error) {
    world.err(`room: ${explain(error)}`);
    return 1;
  }
}
async function within(ms, world, answer) {
  return Promise.race([answer, world.sleep(ms).then(() => {
    throw new RoomError(`no answer in ${ms / 1e3} s`);
  })]);
}
async function listenHere(world, sessions) {
  const sessionId = sessionIdOf(world);
  const owner = Number(world.env.ROOM_OWNER_PID) || null;
  await listen({
    stillHere: () => sessions.read(sessionId) !== null && (owner === null || world.alive(owner)),
    // Looked up each time, so taking another name mid-session needs no restart.
    inbox: () => within(ANSWER_MS, world, listInbox(me(world, sessions).api)),
    looked: () => sessions.touch(sessionId),
    say: world.out,
    log: (event, fields) => world.diagnostics.log(event, fields),
    now: world.now,
    sleep: world.sleep
  });
}

// src/room/src/cli.ts
var folder = join4(homedir2(), ".agent-collab");
async function piped() {
  if (process.stdin.isTTY) return null;
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
var code = await run(process.argv.slice(2), {
  env: process.env,
  identityFile: process.env.AGENT_COLLAB_IDENTITY_FILE?.trim() || defaultIdentityFilePath(),
  sessionsFolder: process.env.GREENROOM_SESSIONS_FOLDER?.trim() || join4(folder, "sessions"),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  input: piped,
  now: Date.now,
  sleep: (ms) => sleep(ms, void 0, { ref: true }),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === "EPERM";
    }
  },
  diagnostics: createDiagnostics(process.env.GREENROOM_LOG?.trim() || join4(folder, "room.jsonl"))
});
process.stdout.write("", () => process.exit(code));
