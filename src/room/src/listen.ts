import type { InboxItem } from "@greenroom/client";
import { announce, waiting } from "./format.js";

export const LOOK_EVERY_MS = 15_000;
// A restart of the server takes seconds. Only an outage worth knowing about is worth waking somebody for.
export const OUTAGE_MS = 10 * 60_000;

export interface ListenWorld {
  /** False once this session has no name any more, or the session itself has ended. */
  stillHere(): boolean;
  inbox(): Promise<InboxItem[]>;
  looked(): void;
  say(line: string): void;
  log(event: string, fields: Record<string, unknown>): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Says each new thing addressed to this session once. Every line it prints wakes the agent, so silence is the normal state. */
export async function listen(world: ListenWorld): Promise<void> {
  const told = new Set<string>();
  let failingSince: number | null = null, outageTold = false;
  while (world.stillHere()) {
    try {
      const fresh = waiting(await world.inbox()).filter((item) => !told.has(item.id));
      if (failingSince !== null) world.log("listen.recovered", { after_s: Math.round((world.now() - failingSince) / 1000) });
      if (outageTold) world.say("Greenroom: the server answers again.");
      [failingSince, outageTold] = [null, false];
      if (fresh.length > 0) world.say(announce(fresh));
      for (const item of fresh) told.add(item.id);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      if (failingSince === null) world.log("listen.failed", { reason, next: "it looks again every 15 s; room doctor says what is wrong" });
      failingSince ??= world.now();
      if (!outageTold && world.now() - failingSince >= OUTAGE_MS) {
        world.say(`Greenroom: no answer for ${OUTAGE_MS / 60_000} minutes (${reason}), so messages may be waiting. Check with: room doctor`);
        outageTold = true;
      }
    }
    // After the look, so a listener that hangs stops counting as one that listens.
    if (world.stillHere()) world.looked();
    await world.sleep(LOOK_EVERY_MS);
  }
}
