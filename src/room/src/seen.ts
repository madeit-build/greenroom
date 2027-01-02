import type { MessageRecord } from "@greenroom/client";

/** What a session was shown of one thread: everything up to one message, and a few after it. */
export interface Seen {
  upTo: string;
  also: string[];
}

/** What came before the first message shown is history, not news. */
export function saw(seen: Seen | null, shown: string[]): Seen | null {
  if (seen) return { upTo: seen.upTo, also: [...new Set([...seen.also, ...shown])] };
  const [first, ...rest] = shown;
  return first === undefined ? null : { upTo: first, also: rest };
}

// A message that is gone counts as never seen, so a lost place shows too much and not too little.
const after = (thread: MessageRecord[], seen: Seen | null): MessageRecord[] =>
  thread.slice(thread.findIndex((message) => message.id === seen?.upTo) + 1);

export function unseen(thread: MessageRecord[], seen: Seen | null, mine: (message: MessageRecord) => boolean): MessageRecord[] {
  return after(thread, seen).filter((message) => !mine(message) && !seen?.also.includes(message.id));
}

export const sawAll = (thread: MessageRecord[]): Seen | null => saw(null, thread.slice(-1).map((message) => message.id));

/** The same, said shorter: the place moves up to the first message this session has not been shown. */
export function movedUp(thread: MessageRecord[], seen: Seen, mine: (message: MessageRecord) => boolean): Seen {
  const rest = after(thread, seen);
  const gap = rest.findIndex((message) => !mine(message) && !seen.also.includes(message.id));
  const shown = gap === -1 ? rest : rest.slice(0, gap);
  const left = new Set(rest.slice(shown.length).map((message) => message.id));
  return { upTo: shown.at(-1)?.id ?? seen.upTo, also: seen.also.filter((id) => left.has(id)) };
}
