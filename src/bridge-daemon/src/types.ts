import type { GreenroomEvent } from "@greenroom/client";

export * from "@greenroom/client";

// Bridge-only aliases: heuristics.ts and its test narrow on these instead of
// switching on GreenroomEvent's `type` field every time.
export type BridgeEvent = GreenroomEvent;
export type MessageCreatedEvent = Extract<GreenroomEvent, { type: "message.created" }>;
export type ThreadResolvedEvent = Extract<GreenroomEvent, { type: "thread.resolved" }>;
