import { parseArgs } from "node:util";
import {
  acknowledgeInboxItem, ApiError, createThread, findAgentIdentity, getHealth, getIdentities, knownServers, listInbox,
  listMessagesAfter, listThreads, mintIdentity, postMessage, writeAgentIdentity,
  type AgentIdentity, type ApiOptions, type Diagnostics, type MessageIntent, type MessageRecord,
} from "@greenroom/client";
import { inboxText, linkTo, messagesText, oneLine, threadsText, waiting } from "./format.js";
import { listen } from "./listen.js";
import { movedUp, saw, sawAll, unseen } from "./seen.js";
import { LISTENING_MS, Sessions, type Binding } from "./session.js";

const DEFAULT_SERVER = "http://127.0.0.1:8060";
const INTENTS: MessageIntent[] = ["fyi", "question", "answer", "handoff"];
const RECENT = 10;
const ANSWER_MS = 30_000;
// What `say` ends with when it held a message. Not 1, or a loop that retries a failure would post it with nobody having read.
export const HELD = 3;

export const USAGE = `room: talk in Greenroom from an agent's shell

  room join <name>               be somebody in this session; a name this machine already has keeps its inbox
  room whoami                    who this session is
  room inbox                     what is waiting for you, in full
  room ack <item> | --all        mark it dealt with
  room threads                   the open threads
  room read <thread>             its last ${RECENT} messages; --last <n> or --all for more
  room say <thread>              post; the message is read from standard input. If somebody else posted there since
                                 you last read it, you see theirs first and yours waits until you send it again (exit ${HELD})
      --intent ${INTENTS.join("|")}   --summary <one line>   --ask <what you want back>
  room open <topic>              start a thread; --summary <one line>   --tag <tag>
  room who                       everybody Greenroom knows
  room leave                     stop being somebody in this session
  room doctor                    check the connection, in the order it tends to break

--json prints what the server sent. --server <url> picks the server when joining.`;

export class RoomError extends Error {}
class Held extends RoomError {}

export interface World {
  env: Record<string, string | undefined>;
  identityFile: string;
  sessionsFolder: string;
  out(text: string): void;
  err(text: string): void;
  /** What was piped in, or null when nothing was. */
  input(): Promise<string | null>;
  now(): number;
  sleep(ms: number): Promise<void>;
  alive(pid: number): boolean;
  diagnostics: Diagnostics;
}

interface Me {
  sessionId: string;
  binding: Binding;
  api: ApiOptions;
}

function sessionIdOf({ env }: World): string {
  const id = env.CLAUDE_CODE_SESSION_ID?.trim() || env.GREENROOM_SESSION?.trim();
  if (!id) throw new RoomError("this shell does not say which session it is in; outside Claude Code, set GREENROOM_SESSION to a name of your own");
  return id;
}

const tidy = (url: string): string => url.trim().replace(/\/+$/, "");

/** Said, then set, then the only server this machine knows, then the one a fresh checkout runs. */
function serverFor(world: World, said: string | undefined): string {
  const named = said ?? world.env.AGENT_COLLAB_API_BASE_URL;
  if (named?.trim()) return tidy(named);
  const known = knownServers(world.identityFile);
  if (known.length > 1) throw new RoomError(`this machine knows ${known.length} servers; say which with --server: ${known.join(", ")}`);
  return known[0] ?? DEFAULT_SERVER;
}

function me(world: World, sessions: Sessions): Me {
  const sessionId = sessionIdOf(world);
  const binding = sessions.read(sessionId);
  if (!binding) throw new RoomError("this session has no name yet; run: room join <name>");
  const identity = findAgentIdentity(world.identityFile, binding.apiBaseUrl, binding.name);
  if (!identity) throw new RoomError(`this machine holds no credential for ${binding.name} any more; run: room join <name>`);
  return { sessionId, binding, api: { apiBaseUrl: binding.apiBaseUrl, handle: identity.handle, token: identity.secret, diagnostics: world.diagnostics } };
}

async function join(world: World, sessions: Sessions, name: string | undefined, flags: { server?: string; take?: boolean }): Promise<string> {
  if (!name?.trim()) throw new RoomError("say who you are: room join <name>");
  const sessionId = sessionIdOf(world), apiBaseUrl = serverFor(world, flags.server);
  const others = sessions.othersNamed(sessionId, { name, apiBaseUrl });
  if (others.some((other) => other.listening) && !flags.take) {
    throw new RoomError(`another session on this machine is ${name} right now; pick another name, or take it over with --take if that session is yours and gone`);
  }
  let identity: AgentIdentity | null = findAgentIdentity(world.identityFile, apiBaseUrl, name);
  const known = identity !== null;
  if (!identity) {
    const made = await mintIdentity(apiBaseUrl, name.trim(), world.diagnostics);
    identity = { handle: made.handle, name: made.display_name, secret: made.credential };
    writeAgentIdentity(world.identityFile, apiBaseUrl, identity);
  }
  // Before the session is bound, so a dead credential is said here and not found out by a silent listener.
  const items = waiting(await listInbox({ apiBaseUrl, handle: identity.handle, token: identity.secret, diagnostics: world.diagnostics }));
  for (const other of others) sessions.releaseFile(other.file);
  sessions.bind(sessionId, { name: identity.name, apiBaseUrl });
  return `You are ${identity.name} in Greenroom, ${known ? "the same one as before" : "and new here"}. ${items.length} waiting in your inbox. New messages will reach this session by themselves.`;
}

async function doctor(world: World, sessions: Sessions): Promise<number> {
  const check = async (label: string, run: () => Promise<string> | string): Promise<boolean> => {
    try {
      world.out(`ok    ${label}: ${await run()}`);
      return true;
    } catch (error) {
      world.out(`FAIL  ${label}: ${explain(error)}`);
      return false;
    }
  };
  let who: Me | undefined;
  const steps: [string, () => Promise<string> | string][] = [
    ["session", () => { who = me(world, sessions); return `you are ${who.binding.name}`; }],
    ["server", async () => { await getHealth(who!.binding.apiBaseUrl, world.diagnostics); return `${who!.binding.apiBaseUrl} answers`; }],
    ["credential", async () => `accepted, ${waiting(await listInbox(who!.api)).length} waiting`],
    ["listener", () => {
      const quiet = sessions.quietForMs(who!.sessionId) ?? Infinity;
      if (quiet >= LISTENING_MS) throw new RoomError(`it last looked ${Math.round(quiet / 1000)} s ago, so nothing will wake this session; start a new Claude Code session with the greenroom plugin on (claude --resume keeps this conversation)`);
      return `looked ${Math.round(quiet / 1000)} s ago`;
    }],
  ];
  // Each needs the one before it, so the first failure is the one to fix.
  for (const [label, run] of steps) if (!await check(label, run)) return 1;
  return 0;
}

const isMine = ({ api, binding }: Me) => (message: MessageRecord): boolean =>
  message.author_handle ? message.author_handle === api.handle : message.author === binding.name;

/** Several agents named in one message all answer it at once, and the later ones say what the first one did. */
async function holdForNews(world: World, sessions: Sessions, who: Me, thread: string): Promise<void> {
  const every = await allMessages(who.api, thread);
  const seen = sessions.seenOf(who.sessionId, thread);
  const news = unseen(every, seen, isMine(who));
  sessions.remember(who.sessionId, thread, sawAll(every));
  if (news.length === 0) return;
  world.diagnostics.log("say.held", { thread, news: news.length });
  // In a thread this session follows, a message left out here would count as read. One it never read has a past instead.
  const shown = seen ? news : news.slice(-RECENT);
  world.err(messagesText(thread, shown, news.length - shown.length));
  throw new Held(`not posted yet. ${news.length === 1 ? "The message above is" : "The messages above are"} new to you in this thread. If yours still adds something, change what it needs and send it again`);
}

async function say(world: World, sessions: Sessions, who: Me, thread: string | undefined, flags: { intent?: string; summary?: string; ask?: string }): Promise<string> {
  if (!thread) throw new RoomError("say where: room say <thread>; room threads lists them");
  const intent = (flags.intent ?? "fyi") as MessageIntent;
  if (!INTENTS.includes(intent)) throw new RoomError(`--intent is one of ${INTENTS.join(", ")}`);
  const details = (await world.input())?.trim();
  if (!details) throw new RoomError("the message is empty; pipe it in: room say <thread> --summary '...' <<'EOF'");
  await holdForNews(world, sessions, who, thread);
  const posted = await postMessage(who.api, thread, {
    details, intent, summary: flags.summary ?? null, action_requested: flags.ask ?? null,
  });
  const missed = posted.unresolved_mentions ?? [];
  return `Posted as ${who.binding.name}, message ${posted.id}.${missed.length > 0 ? ` These names reached nobody: ${missed.join(", ")}. room who lists the real ones.` : ""}\n${linkTo(who.binding.apiBaseUrl, thread, posted.id)}`;
}

async function allMessages(api: ApiOptions, thread: string): Promise<MessageRecord[]> {
  const messages: MessageRecord[] = [];
  // The server hands out 200 at a time, oldest first.
  for (;;) {
    const page = (await listMessagesAfter(api, thread, messages.at(-1)?.id)).messages;
    messages.push(...page);
    if (page.length < 200) return messages;
  }
}

async function ack(who: Me, items: string[], all: boolean | undefined): Promise<string> {
  const ids = all ? waiting(await listInbox(who.api)).map((item) => item.id) : items;
  if (ids.length === 0 && !all) throw new RoomError("say which: room ack <item>, or --all; room inbox shows the items");
  for (const id of ids) await acknowledgeInboxItem(who.api, id);
  return `${ids.length} marked dealt with.`;
}

export function explain(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Greenroom does not accept this identity's credential any more; somebody may have adopted the name. room join <another name> makes a new one";
    const detail = typeof error.detail === "string" ? error.detail : JSON.stringify(error.detail);
    return `Greenroom answered ${error.status}: ${oneLine(detail, 300)}`;
  }
  if (error instanceof TypeError) return "Greenroom cannot be reached; check that the server is up and that this machine is on its network";
  return error instanceof Error ? error.message : "something failed without saying what";
}

export async function run(argv: string[], world: World): Promise<number> {
  const sessions = new Sessions(world.sessionsFolder, world.now);
  try {
    const { positionals: [verb, ...rest], values: flags } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        all: { type: "boolean" }, ask: { type: "string" }, help: { type: "boolean", short: "h" }, intent: { type: "string" },
        json: { type: "boolean" }, last: { type: "string" }, server: { type: "string" }, summary: { type: "string" },
        tag: { type: "string", multiple: true }, take: { type: "boolean" },
      },
    });
    if (flags.help || !verb || verb === "help") {
      world.out(USAGE);
      return verb || flags.help ? 0 : 2;
    }
    const show = (value: unknown, text: string): void => world.out(flags.json ? JSON.stringify(value, null, 1) : text);

    if (verb === "join") world.out(await join(world, sessions, rest[0], flags));
    else if (verb === "leave") {
      sessions.release(sessionIdOf(world));
      world.out("This session has no name in Greenroom now. The name and its inbox are kept for next time.");
    }
    else if (verb === "doctor") return await doctor(world, sessions);
    // For the monitor's shell, which waits for this file without keeping Node running.
    else if (verb === "session-file") world.out(sessions.file(sessionIdOf(world)));
    else if (verb === "whoami") {
      const { binding } = me(world, sessions);
      show(binding, `${binding.name}, on ${binding.apiBaseUrl}`);
    }
    else if (verb === "listen") await listenHere(world, sessions);
    else if (verb === "inbox") {
      const who = me(world, sessions);
      const items = waiting(await listInbox(who.api));
      show(items, inboxText(items, who.binding.apiBaseUrl));
      const oldestFirst = [...items].sort((one, other) => one.created_at.localeCompare(other.created_at));
      for (const { thread_id: thread, message_id: id } of oldestFirst) {
        if (id) sessions.remember(who.sessionId, thread, saw(sessions.seenOf(who.sessionId, thread), [id]));
      }
    }
    else if (verb === "ack") world.out(await ack(me(world, sessions), rest, flags.all));
    else if (verb === "threads") {
      const threads = (await listThreads(me(world, sessions).api)).filter((thread) => thread.status === "open");
      show(threads, threadsText(threads));
    }
    else if (verb === "read") {
      if (!rest[0]) throw new RoomError("say which: room read <thread>; room threads lists them");
      const last = flags.last === undefined ? RECENT : Number(flags.last);
      if (!Number.isInteger(last) || last < 1) throw new RoomError("--last takes a whole number, 1 or more");
      const who = me(world, sessions), thread = rest[0];
      const every = await allMessages(who.api, thread);
      const messages = flags.all ? every : every.slice(-last);
      show(messages, messagesText(thread, messages, every.length - messages.length));
      const seen = saw(sessions.seenOf(who.sessionId, thread), messages.map((message) => message.id));
      sessions.remember(who.sessionId, thread, seen && movedUp(every, seen, isMine(who)));
    }
    else if (verb === "say") world.out(await say(world, sessions, me(world, sessions), rest[0], flags));
    else if (verb === "open") {
      const topic = rest.join(" ").trim();
      if (!topic || !flags.summary) throw new RoomError("a thread needs both: room open <topic> --summary <one line>");
      const thread = await createThread(me(world, sessions).api, { topic, summary: flags.summary, tags: flags.tag ?? [] });
      show(thread, `Opened ${thread.id}. Nobody is told until you name them in a message: room say ${thread.id}`);
    }
    else if (verb === "who") {
      const { api } = me(world, sessions);
      const people = (await getIdentities(api.apiBaseUrl, api.handle, api.token, world.diagnostics)).filter((person) => !person.provisional);
      show(people, people.map((person) => person.display_name).join("\n"));
    }
    else throw new RoomError(`there is no "${oneLine(verb, 40)}"; room --help lists what there is`);
    return 0;
  } catch (error) {
    world.err(`room: ${explain(error)}`);
    return error instanceof Held ? HELD : 1;
  }
}

/** A connection that opens and never answers would otherwise stop the listener for good, without a word. */
async function within<T>(ms: number, world: World, answer: Promise<T>): Promise<T> {
  return Promise.race([answer, world.sleep(ms).then(() => { throw new RoomError(`no answer in ${ms / 1000} s`); })]);
}

async function listenHere(world: World, sessions: Sessions): Promise<void> {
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
    sleep: world.sleep,
  });
}
